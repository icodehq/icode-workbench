import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { closeChild } from '../../process/child'
import { spawnCommand } from '../../process/command'
import { onLines } from '../../process/lines'
import {
  OutputTail,
  capReason,
  formatAntigravityExitReason,
} from './output-tail'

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

export interface AcpExitInfo {
  code: number | null
  signal: NodeJS.Signals | null
}

export interface AcpClientOptions {
  program: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  onNotification(method: string, params: unknown): void
  onRequest(method: string, params: unknown): Promise<unknown>
  onLog?(stream: 'stdout' | 'stderr', text: string): void
  onExit?(reason: string, info: AcpExitInfo): void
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
  private readonly onExit: ((reason: string, info: AcpExitInfo) => void) | undefined
  private readonly stderrTail = new OutputTail()
  private readonly stdoutTail = new OutputTail()
  private readonly stderrDecoder = new StringDecoder('utf8')
  private nextId = 1
  private closed = false
  private failed = false
  private exited = false
  private exitReason: string | null = null
  private exitInfo: AcpExitInfo | null = null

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
      this.stderrTail.push(this.stderrDecoder.write(chunk))
      this.onLog?.('stderr', chunk.toString())
    })
    this.child.on('error', (error) => {
      this.exited = true
      this.fail(this.withTail(error.message), { code: null, signal: null })
    })
    this.child.on('close', (code, signal) => {
      this.exited = true
      const detail = signal !== null
        ? `signal ${signal}`
        : `code ${code ?? 'unknown'}`
      const reason = formatAntigravityExitReason(detail, this.outputTail())
      this.fail(reason, { code: code ?? null, signal: signal ?? null })
    })
  }

  get alive(): boolean {
    return !this.closed && !this.failed
  }

  get failureReason(): string | null {
    return this.exitReason
  }

  get failureInfo(): AcpExitInfo | null {
    return this.exitInfo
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
    this.rejectPending(new Error('Antigravity ACP connection closed'))
    if (
      this.exited
      || this.child.exitCode !== null
      || this.child.signalCode !== null
    ) {
      return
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
      this.stdoutTail.push(`${line}\n`)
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

  private outputTail(): string {
    this.stderrTail.push(this.stderrDecoder.end())
    const stderr = this.stderrTail.text()
    if (stderr !== '') return stderr
    return this.stdoutTail.text()
  }

  private withTail(base: string): string {
    const tail = this.outputTail()
    return tail === '' ? base : capReason(`${base}: ${tail}`)
  }

  private rejectPending(error: Error): void {
    for (const [key, pending] of this.pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(key)
    }
  }

  private fail(reason: string, info: AcpExitInfo): void {
    if (this.closed || this.failed) return
    this.failed = true
    this.closed = true
    this.exitReason = reason
    this.exitInfo = info
    this.onExit?.(reason, info)
    this.rejectPending(new Error(reason))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
