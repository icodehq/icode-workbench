import { PassThrough } from 'node:stream'
import { AdapterRegistry } from '../src/adapters/registry'
import { Bridge } from '../src/bridge'
import { Logger } from '../src/process/logs'
import { onLines } from '../src/process/lines'
import {
  PROTOCOL_VERSION,
  type BridgeEvent,
  type HarnessId,
  type InitializeResult,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from '../src/protocol/types'
import type { AgentAdapter } from '../src/adapters/types'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export type BridgeRequestHandler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>

export class HostDriver {
  private readonly toBridge = new PassThrough()
  private readonly fromBridge = new PassThrough()
  private readonly bridge: Bridge
  private readonly pending = new Map<string, PendingCall>()
  private readonly events: BridgeEvent[] = []
  private readonly rawFrames: unknown[] = []
  private readonly waiters: Array<{
    predicate: (event: BridgeEvent) => boolean
    resolve: (event: BridgeEvent) => void
    timer: NodeJS.Timeout
  }> = []
  private nextId = 0
  private requestHandler: BridgeRequestHandler = async () => ({})
  private closed = false

  constructor(adapters: readonly AgentAdapter[], logger = new Logger('error')) {
    const registry = new AdapterRegistry(adapters)
    this.bridge = new Bridge({
      input: this.toBridge,
      output: this.fromBridge,
      registry,
      logger,
      bridgeVersion: '0.0.0-test',
    })
    onLines(this.fromBridge, (line) => this.handleLine(line))
    this.bridge.start()
  }

  setRequestHandler(handler: BridgeRequestHandler): void {
    this.requestHandler = handler
  }

  async initialize(): Promise<InitializeResult> {
    return this.call('initialize', { protocol: PROTOCOL_VERSION }) as Promise<InitializeResult>
  }

  async create(
    sessionId: string,
    harness: HarnessId = 'claude',
    cwd = process.cwd(),
  ): Promise<unknown> {
    return this.call('session.create', {
      sessionId,
      harness,
      launch: { cwd },
    })
  }

  async resume(
    sessionId: string,
    providerHandle: string,
    harness: HarnessId = 'claude',
  ): Promise<unknown> {
    return this.call('session.resume', {
      sessionId,
      harness,
      providerHandle,
      launch: { cwd: process.cwd() },
    })
  }

  async prompt(sessionId: string, text: string, turnId?: string): Promise<unknown> {
    return this.call('session.prompt', {
      sessionId,
      ...(turnId === undefined ? {} : { turnId }),
      input: { text },
    })
  }

  async cancel(sessionId: string, turnId: string): Promise<unknown> {
    return this.call('turn.cancel', { sessionId, turnId })
  }

  async closeSession(sessionId: string): Promise<unknown> {
    return this.call('session.close', { sessionId })
  }

  async call(method: string, params: unknown): Promise<unknown> {
    const id = `host:${++this.nextId}`
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  waitForEvent(
    predicate: (event: BridgeEvent) => boolean,
    timeoutMs = 2_000,
  ): Promise<BridgeEvent> {
    const existing = this.events.find(predicate)
    if (existing !== undefined) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.resolve === resolve)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new Error('timed out waiting for bridge event'))
      }, timeoutMs)
      this.waiters.push({ predicate, resolve, timer })
    })
  }

  async waitForEventType(
    type: BridgeEvent['type'],
    sessionId: string,
    timeoutMs = 2_000,
  ): Promise<BridgeEvent> {
    return this.waitForEvent(
      (event) => event.sessionId === sessionId && event.type === type,
      timeoutMs,
    )
  }

  eventsFor(sessionId: string): BridgeEvent[] {
    return this.events.filter((event) => event.sessionId === sessionId)
  }

  sendRaw(line: string): void {
    this.toBridge.write(line.endsWith('\n') ? line : `${line}\n`)
  }

  async waitForRaw(
    predicate: (frame: unknown) => boolean,
    timeoutMs = 2_000,
  ): Promise<unknown> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = this.rawFrames.find(predicate)
      if (found !== undefined) return found
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('timed out waiting for raw bridge frame')
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      pending.reject(new Error('host closed'))
    }
    this.pending.clear()
    await this.bridge.close()
    this.toBridge.end()
    this.fromBridge.end()
    for (const waiter of this.waiters) clearTimeout(waiter.timer)
    this.waiters.length = 0
  }

  private handleLine(line: string): void {
    if (line.trim() === '') return
    let message: JsonRpcResponse | {
      jsonrpc: '2.0'
      method: string
      id?: JsonRpcId
      params?: unknown
    }
    try {
      message = JSON.parse(line) as typeof message
    } catch {
      this.rawFrames.push({ unparsed: line })
      return
    }
    this.rawFrames.push(message)
    if ('method' in message) {
      if (message.id === undefined) {
        if (message.method === 'event') this.handleEvent(message.params as BridgeEvent)
        return
      }
      void this.handleBridgeRequest(message.id, message.method, message.params)
      return
    }
    const pending = this.pending.get(String(message.id))
    if (pending === undefined) return
    this.pending.delete(String(message.id))
    if (message.error !== undefined) {
      pending.reject(new Error(message.error.message))
    } else {
      pending.resolve(message.result)
    }
  }

  private handleEvent(event: BridgeEvent): void {
    this.events.push(event)
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index]
      if (waiter === undefined || !waiter.predicate(event)) continue
      clearTimeout(waiter.timer)
      this.waiters.splice(index, 1)
      waiter.resolve(event)
    }
  }

  private async handleBridgeRequest(
    id: JsonRpcId,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      const result = await this.requestHandler(
        method,
        typeof params === 'object' && params !== null
          ? params as Record<string, unknown>
          : {},
      )
      this.write({ jsonrpc: '2.0', id, result })
    } catch (cause) {
      this.write({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: cause instanceof Error ? cause.message : String(cause),
        },
      })
    }
  }

  private write(message: JsonRpcRequest | JsonRpcResponse): void {
    this.toBridge.write(`${JSON.stringify(message)}\n`)
  }
}
