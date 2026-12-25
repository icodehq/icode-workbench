import type { ChildProcess } from 'node:child_process'
import { closeChild } from '../../process/child'
import { spawnCommand } from '../../process/command'
import { onLines } from '../../process/lines'

/** A JSON-RPC error returned by the ACP server. */
export class AcpRpcError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'AcpRpcError'
    this.code = code
    this.data = data
  }
}

export interface AcpClientOptions {
  program: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  onNotification(method: string, params: unknown): void
  onRequest(method: string, params: unknown): Promise<unknown>
  onLog?(stream: 'stdout' | 'stderr', text: string): void
  onExit?(reason: string): void
}

export interface AcpRequestOptions {
  timeoutMs?: number
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: NodeJS.Timeout
}

/**
 * Minimal ACP JSON-RPC 2.0 peer over newline-delimited stdio. The server may
 * send requests back to us (permissions, questions, tooling) while we wait for
 * a response to ours.
 */
export class AcpClient {
  private readonly child: ChildProcess
  private readonly pending = new Map<string, PendingCall>()
  private readonly onNotification: (method: string, params: unknown) => void
  private readonly onRequest: (method: string, params: unknown) => Promise<unknown>
  private readonly onLog: ((stream: 'stdout' | 'stderr', text: string) => void) | undefined
  private readonly onExit: ((reason: string) => void) | undefined
  private nextId = 1
  private closed = false
  private failed = false

  constructor(options: AcpClientOptions) {
    this.onNotification = options.onNotification
    this.onRequest = options.onRequest
    this.onLog = options.onLog
    this.onExit = options.onExit
    this.child = spawnCommand(options.program, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.child.stdin?.on('error', () => undefined)
    onLines(this.child.stdout!, (line) => this.handleLine(line))
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.onLog?.('stderr', chunk.toString())
    })
    this.child.on('error', (error) => this.fail(error.message))
    this.child.on('exit', (code, signal) => {
      const detail = signal !== null
        ? `signal ${signal}`
        : `code ${code ?? 'unknown'}`
      this.fail(`Antigravity exited with ${detail}`)
    })
  }

  request(method: string, params?: unknown, options: AcpRequestOptions = {}): Promise<unknown> {
    if (this.closed || this.failed) {
      return Promise.reject(new Error('Antigravity ACP connection is closed'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const call: PendingCall = { resolve, reject }
      if (options.timeoutMs !== undefined) {
        call.timer = setTimeout(() => {
          this.pending.delete(String(id))
          reject(new Error(`Antigravity ACP ${method} timed out`))
        }, options.timeoutMs)
        call.timer.unref()
      }
      this.pending.set(String(id), call)
      this.write(params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.closed || this.failed) return
    this.write(params === undefined
      ? { jsonrpc: '2.0', method }
      : { jsonrpc: '2.0', method, params })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const [key, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pending.reject(new Error('Antigravity ACP connection closed'))
      this.pending.delete(key)
    }
    await closeChild(this.child).catch(() => undefined)
  }

  private write(message: Record<string, unknown>): void {
    if (this.closed || this.failed) return
    try {
      this.child.stdin?.write(`${JSON.stringify(message)}\n`)
    } catch {
      // The process may have exited between the state check and the write.
    }
  }

  private respond(id: string | number, result: unknown): void {
    this.write({ jsonrpc: '2.0', id, result })
  }

  private respondError(id: string | number, code: number, message: string, data?: unknown): void {
    this.write({
      jsonrpc: '2.0',
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    })
  }

  private handleLine(line: string): void {
    if (line.trim() === '') return
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      this.onLog?.('stdout', line)
      return
    }
    if (!isRecord(record)) return
    const method = record['method']
    if (typeof method === 'string') {
      const id = record['id']
      if (typeof id === 'string' || typeof id === 'number') {
        void this.handleServerRequest(id, method, record['params'])
      } else {
        this.onNotification(method, record['params'])
      }
      return
    }
    const id = record['id']
    if (typeof id !== 'string' && typeof id !== 'number') return
    const pending = this.pending.get(String(id))
    if (pending === undefined) return
    this.pending.delete(String(id))
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    const error = record['error']
    if (isRecord(error)) {
      const code = typeof error['code'] === 'number' ? error['code'] : -32603
      const message = typeof error['message'] === 'string' ? error['message'] : 'ACP request failed'
      pending.reject(new AcpRpcError(code, message, error['data']))
      return
    }
    pending.resolve(record['result'])
  }

  private async handleServerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      const result = await this.onRequest(method, params)
      this.respond(id, result)
    } catch (cause) {
      if (cause instanceof AcpRpcError) {
        this.respondError(id, cause.code, cause.message, cause.data)
      } else {
        this.respondError(
          id,
          -32603,
          cause instanceof Error ? cause.message : String(cause),
        )
      }
    }
  }

  private fail(reason: string): void {
    if (this.closed || this.failed) return
    this.failed = true
    this.closed = true
    this.onExit?.(reason)
    for (const [key, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pending.reject(new Error(reason))
      this.pending.delete(key)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
