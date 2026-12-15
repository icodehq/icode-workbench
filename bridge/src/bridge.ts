import { onLines } from './process/lines'
import type { Readable, Writable } from 'node:stream'
import type { AdapterRegistry } from './adapters/registry'
import {
  BridgeError,
  ErrorCodes,
  internalError,
  invalidParams,
} from './protocol/errors'
import {
  PROTOCOL_VERSION,
  isRecord,
  type BridgeEvent,
  type InitializeParams,
  type InitializeResult,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type ModelsListParams,
  type PermissionMode,
  type PromptInput,
  type SessionCloseParams,
  type SessionCreateParams,
  type SessionPromptParams,
  type SessionResumeParams,
  type TurnCancelParams,
  type WireMessage,
} from './protocol/types'
import type { Logger } from './process/logs'
import { SessionManager, type HostRequester } from './sessions/manager'

const MAX_FRAME_BYTES = 8 * 1024 * 1024

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  removeAbort: () => void
}

export interface BridgeOptions {
  input: Readable
  output: Writable
  registry: AdapterRegistry
  logger: Logger
  bridgeVersion: string
}

export class Bridge implements HostRequester {
  private readonly input: Readable
  private readonly output: Writable
  private readonly registry: AdapterRegistry
  private readonly logger: Logger
  private readonly bridgeVersion: string
  private readonly manager: SessionManager
  private readonly pending = new Map<string, PendingRequest>()
  private readonly writeQueue: string[] = []
  private nextRequestId = 0
  private initialized = false
  private started = false
  private closing = false
  private readonly closeListeners = new Set<() => void>()

  constructor(options: BridgeOptions) {
    this.input = options.input
    this.output = options.output
    this.registry = options.registry
    this.logger = options.logger
    this.bridgeVersion = options.bridgeVersion
    this.manager = new SessionManager(
      this.registry,
      this,
      this.logger,
      (event) => this.sendEvent(event),
    )
  }

  start(): void {
    if (this.started) return
    this.started = true
    onLines(
      this.input,
      (line) => this.handleLine(line),
      () => { void this.close() },
    )
    this.output.on('drain', () => this.flush())
  }

  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    for (const [id, pending] of this.pending) {
      pending.removeAbort()
      pending.reject(new BridgeError(ErrorCodes.bridgeShuttingDown, 'bridge shutting down'))
      this.pending.delete(id)
    }
    await this.manager.shutdown()
    for (const listener of this.closeListeners) listener()
    this.closeListeners.clear()
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closing) {
      return Promise.reject(new BridgeError(ErrorCodes.bridgeShuttingDown, 'bridge shutting down'))
    }
    const id = `bridge:${++this.nextRequestId}`
    return new Promise((resolve, reject) => {
      const removeAbort = (): void => {
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        this.pending.delete(id)
        removeAbort()
        reject(new BridgeError(ErrorCodes.cancelled, `request cancelled: ${method}`))
      }
      if (signal?.aborted === true) {
        reject(new BridgeError(ErrorCodes.cancelled, `request cancelled: ${method}`))
        return
      }
      this.pending.set(id, { resolve, reject, removeAbort })
      signal?.addEventListener('abort', onAbort, { once: true })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  private handleLine(line: string): void {
    if (line.trim() === '') return
    if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
      this.logger.warn('received an oversized protocol frame')
      this.send({
        jsonrpc: '2.0',
        id: 'oversized',
        error: { code: ErrorCodes.invalidRequest, message: 'frame exceeds 8 MiB' },
      })
      return
    }
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.logger.warn('received invalid JSON frame')
      this.send({
        jsonrpc: '2.0',
        id: 'invalid',
        error: { code: ErrorCodes.invalidRequest, message: 'invalid JSON' },
      })
      return
    }
    if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
      this.logger.warn('received non-JSON-RPC frame')
      return
    }
    if (typeof message['method'] === 'string') {
      if (message['id'] === undefined) {
        this.handleNotification(message['method'])
        return
      }
      void this.handleRequest(message as unknown as JsonRpcRequest)
      return
    }
    if (message['id'] !== undefined) {
      this.handleResponse(message as unknown as JsonRpcResponse)
    }
  }

  private handleNotification(method: string): void {
    if (method === 'shutdown') void this.close()
    else this.logger.debug(`ignored notification ${method}`)
  }

  private async handleRequest(request: JsonRpcRequest): Promise<void> {
    try {
      if (!this.initialized && request.method !== 'initialize') {
        throw new BridgeError(
          ErrorCodes.unsupportedProtocol,
          'initialize must be the first request',
        )
      }
      const result = await this.dispatch(request.method, request.params)
      this.send({ jsonrpc: '2.0', id: request.id, result })
    } catch (cause) {
      const error = cause instanceof BridgeError
        ? cause
        : internalError(cause instanceof Error ? cause.message : String(cause))
      this.logger.warn(`request ${request.method} failed`, { error: error.message })
      this.send({ jsonrpc: '2.0', id: request.id, error: error.toRpcError() })
    }
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.initialize(params)
      case 'ping':
        return { ok: true, time: Date.now() }
      case 'session.create':
        return this.createSession(params)
      case 'session.resume':
        return this.resumeSession(params)
      case 'session.prompt':
        return this.prompt(params)
      case 'turn.cancel':
        return this.cancelTurn(params)
      case 'turn.steer':
        return this.steerTurn(params)
      case 'session.compact':
        return this.compactSession(params)
      case 'session.setPermissionMode':
        return this.setPermissionMode(params)
      case 'session.stopBackgroundTask':
        return this.stopBackgroundTask(params)
      case 'session.close':
        return this.closeSession(params)
      case 'models.list':
        return this.listModels(params)
      case 'commands.list':
        return this.listCommands(params)
      default:
        throw new BridgeError(ErrorCodes.methodNotFound, `unknown method: ${method}`)
    }
  }

  private initialize(params: unknown): InitializeResult {
    const value = requireRecord(params)
    const protocol = value['protocol']
    if (protocol !== PROTOCOL_VERSION) {
      throw new BridgeError(
        ErrorCodes.unsupportedProtocol,
        `unsupported protocol ${String(protocol)}; bridge supports ${PROTOCOL_VERSION}`,
      )
    }
    const initialize = value as unknown as InitializeParams
    if (
      initialize.logLevel !== undefined
      && !['debug', 'info', 'warn', 'error'].includes(initialize.logLevel)
    ) {
      throw invalidParams('invalid log level')
    }
    this.initialized = true
    this.logger.info('initialized', {
      protocol: PROTOCOL_VERSION,
      hostVersion: initialize.hostVersion ?? 'unknown',
    })
    return {
      bridgeVersion: this.bridgeVersion,
      protocol: PROTOCOL_VERSION,
      adapters: this.registry.descriptions(),
    }
  }

  private async createSession(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    requireString(value, 'sessionId')
    requireString(value, 'harness')
    requireRecord(value['launch'])
    const created = await this.manager.create(value as unknown as SessionCreateParams)
    return {
      sessionId: created.id,
      ...(created.providerHandle === null ? {} : { providerHandle: created.providerHandle }),
      capabilities: created.capabilities,
    }
  }

  private async resumeSession(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    requireString(value, 'sessionId')
    requireString(value, 'harness')
    requireString(value, 'providerHandle')
    requireRecord(value['launch'])
    const resumed = await this.manager.resume(value as unknown as SessionResumeParams)
    return {
      sessionId: resumed.id,
      ...(resumed.providerHandle === null ? {} : { providerHandle: resumed.providerHandle }),
      capabilities: resumed.capabilities,
    }
  }

  private async prompt(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    const sessionId = requireString(value, 'sessionId')
    const input = requireRecord(value['input'])
    const text = requireString(input, 'text')
    const attachments = optionalStringArray(input, 'attachments')
    const mentions = optionalStringArray(input, 'mentions')
    const turnId = typeof value['turnId'] === 'string' ? value['turnId'] : undefined
    const prompt: PromptInput = {
      text,
      ...(attachments === undefined ? {} : { attachments }),
      ...(mentions === undefined ? {} : { mentions }),
    }
    return this.manager.prompt(sessionId, prompt, turnId)
  }

  private async cancelTurn(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    await this.manager.cancel(
      requireString(value, 'sessionId'),
      requireString(value, 'turnId'),
    )
    return { ok: true }
  }

  private async steerTurn(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    const input = requireRecord(value['input'])
    const text = requireString(input, 'text')
    const attachments = optionalStringArray(input, 'attachments')
    const mentions = optionalStringArray(input, 'mentions')
    const prompt: PromptInput = {
      text,
      ...(attachments === undefined ? {} : { attachments }),
      ...(mentions === undefined ? {} : { mentions }),
    }
    await this.manager.steer(
      requireString(value, 'sessionId'),
      requireString(value, 'turnId'),
      prompt,
    )
    return { ok: true }
  }

  private async compactSession(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    await this.manager.compact(requireString(value, 'sessionId'))
    return { ok: true }
  }

  private async stopBackgroundTask(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    await this.manager.stopBackgroundTask(
      requireString(value, 'sessionId'),
      typeof value['taskId'] === 'string' && value['taskId'] !== '' ? value['taskId'] : undefined,
    )
    return { ok: true }
  }

  private async setPermissionMode(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    const mode = requireString(value, 'mode')
    if (!['ask', 'accept-edits', 'auto', 'full-access'].includes(mode)) {
      throw invalidParams(`unknown permission mode: ${mode}`)
    }
    return this.manager.setPermissionMode(
      requireString(value, 'sessionId'),
      mode as PermissionMode,
    )
  }

  private async closeSession(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    await this.manager.close(requireString(value, 'sessionId'))
    return { ok: true }
  }

  private async listModels(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    const harness = requireString(value, 'harness') as ModelsListParams['harness']
    const launch = value['launch'] === undefined ? undefined : requireRecord(value['launch'])
    const models = await this.manager.listModels(harness, launch as never)
    return { models }
  }

  private async listCommands(params: unknown): Promise<unknown> {
    const value = requireRecord(params)
    const harness = requireString(value, 'harness') as ModelsListParams['harness']
    const launch = value['launch'] === undefined ? undefined : requireRecord(value['launch'])
    const sessionId = typeof value['sessionId'] === 'string' ? value['sessionId'] : undefined
    const commands = await this.manager.listCommands(harness, launch as never, sessionId)
    return { commands }
  }

  private handleResponse(response: JsonRpcResponse): void {
    const id = String(response.id)
    const pending = this.pending.get(id)
    if (pending === undefined) {
      this.logger.debug(`response for unknown request ${id}`)
      return
    }
    this.pending.delete(id)
    pending.removeAbort()
    if (response.error !== undefined) {
      pending.reject(new BridgeError(
        response.error.code,
        response.error.message,
        response.error.data,
      ))
      return
    }
    pending.resolve(response.result)
  }

  private sendEvent(event: BridgeEvent): void {
    this.send({ jsonrpc: '2.0', method: 'event', params: event })
  }

  private send(message: WireMessage): void {
    const frame = JSON.stringify(message)
    if (Buffer.byteLength(frame, 'utf8') > MAX_FRAME_BYTES) {
      this.logger.error('dropped an oversized protocol frame', {
        method: 'method' in message ? message.method : 'response',
      })
      return
    }
    this.writeQueue.push(frame)
    this.flush()
  }

  private flush(): void {
    while (this.writeQueue.length > 0) {
      const frame = this.writeQueue.shift()
      if (frame === undefined) return
      const writable = this.output.write(`${frame}\n`)
      if (!writable) return
    }
  }
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidParams('expected an object')
  return value
}

function requireString(value: Record<string, unknown>, key: string): string {
  const field = value[key]
  if (typeof field !== 'string' || field === '') {
    throw invalidParams(`${key} must be a non-empty string`)
  }
  return field
}

function optionalStringArray(
  value: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const field = value[key]
  if (field === undefined) return undefined
  if (!Array.isArray(field) || !field.every((entry) => typeof entry === 'string')) {
    throw invalidParams(`${key} must be an array of strings`)
  }
  return field
}
