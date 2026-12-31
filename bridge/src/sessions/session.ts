import type { AgentAdapter, AgentSession, AdapterEvent, SessionContext } from '../adapters/types'
import {
  BridgeError,
  ErrorCodes,
  invalidParams,
  internalError,
} from '../protocol/errors'
import type {
  BridgeEvent,
  Capabilities,
  CommandInfo,
  EventType,
  PermissionDecision,
  PermissionMode,
  PermissionModeResult,
  PermissionRequestParams,
  PromptInput,
  QuestionAnswer,
  QuestionRequestParams,
  SessionCreateParams,
  SessionResumeParams,
} from '../protocol/types'
import type { Logger } from '../process/logs'
import type { RequestState, SessionState, TurnState } from './state'

export interface HostRequester {
  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
}

const terminalEvents = new Set<EventType>([
  'turn.completed',
  'turn.failed',
  'turn.cancelled',
])

const turnScopedEvents = new Set<EventType>([
  'message.delta',
  'message.completed',
  'reasoning.delta',
  'reasoning.completed',
  'tool.started',
  'tool.updated',
  'tool.completed',
  'command.output',
  'file.changed',
  'plan.updated',
  'usage.updated',
])

const durableEvents = new Set<EventType>([
  'subagent.started',
  'subagent.updated',
  'subagent.completed',
  'background_task.updated',
])

export class Session {
  readonly id: string
  readonly harness: SessionCreateParams['harness']
  readonly capabilities: Capabilities
  private readonly resumeHandle: string | null
  private readonly adapter: AgentAdapter
  private readonly host: HostRequester
  private readonly logger: Logger
  private readonly abort = new AbortController()
  private readonly turns = new Map<string, { state: TurnState; startedAt: number }>()
  private readonly turnAborts = new Map<string, AbortController>()
  private agent: AgentSession | null = null
  private seq = 0
  private turnCounter = 0
  private requestCounter = 0
  private activeTurnId: string | null = null
  private state: SessionState = 'creating'
  private closed = false

  private constructor(
    params: SessionCreateParams,
    adapter: AgentAdapter,
    host: HostRequester,
    logger: Logger,
    providerHandle: string | null,
  ) {
    this.id = params.sessionId
    this.harness = params.harness
    this.adapter = adapter
    this.host = host
    this.logger = logger
    this.resumeHandle = providerHandle
    this.capabilities = adapter.capabilities()
  }

  get providerHandle(): string | null {
    return this.resumeHandle ?? this.agent?.providerHandle ?? null
  }

  static async create(
    params: SessionCreateParams,
    adapter: AgentAdapter,
    host: HostRequester,
    logger: Logger,
    sink: (event: BridgeEvent) => void,
  ): Promise<Session> {
    const session = new Session(params, adapter, host, logger, null)
    session.setEmitSink(sink)
    await session.start(params, false)
    return session
  }

  static async resume(
    params: SessionResumeParams,
    adapter: AgentAdapter,
    host: HostRequester,
    logger: Logger,
    sink: (event: BridgeEvent) => void,
  ): Promise<Session> {
    const session = new Session(params, adapter, host, logger, params.providerHandle)
    session.setEmitSink(sink)
    await session.start(params, true)
    return session
  }

  private async start(
    params: SessionCreateParams | SessionResumeParams,
    resume: boolean,
  ): Promise<void> {
    this.currentLaunch = params.launch
    this.currentModel = params.model
    this.currentEffort = params.effort
    this.currentPermissionMode = params.permissionMode
    if (params.permissionMode !== undefined) {
      const modes = this.adapter.permissionModes ?? ['ask', 'full-access']
      const supported = modes.includes(params.permissionMode)
        || (modes.length === 0 && params.permissionMode === 'full-access')
      if (!supported) {
        throw new BridgeError(
          ErrorCodes.unsupportedCapability,
          `permission mode is not supported: ${params.permissionMode}`,
        )
      }
    }
    this.currentOptions = params.options ?? {}
    const context = this.context()
    try {
      this.agent = resume
        ? await this.adapter.resume(context, params as SessionResumeParams)
        : await this.adapter.create(context, params)
      this.state = 'active'
      this.emit({ type: 'session.status', data: { state: 'active' } })
    } catch (cause) {
      this.state = 'failed'
      throw providerError(cause)
    }
  }

  async prompt(input: PromptInput, requestedTurnId?: string): Promise<{ turnId: string }> {
    if (this.closed || this.agent === null) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session ${this.id} is not active`)
    }
    if (this.activeTurnId !== null) {
      throw new BridgeError(
        ErrorCodes.unsupportedCapability,
        `session ${this.id} already has an active turn: ${this.activeTurnId}`,
      )
    }
    if (input.text.trim() === '' && (input.attachments?.length ?? 0) === 0) {
      throw invalidParams('prompt text is empty')
    }

    const turnId = requestedTurnId ?? `turn_${++this.turnCounter}`
    if (this.turns.has(turnId)) {
      throw invalidParams(`turn already exists: ${turnId}`)
    }
    this.turns.set(turnId, { state: 'pending', startedAt: Date.now() })
    this.turnAborts.set(turnId, new AbortController())
    this.activeTurnId = turnId
    this.state = 'active'
    this.emit({ type: 'turn.started', turnId })
    const agent = this.agent
    void agent.send(input, turnId).catch((cause: unknown) => {
      if (this.activeTurnId !== turnId) return
      this.activeTurnId = null
      this.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: cause instanceof Error ? cause.message : String(cause) },
      })
    })
    return { turnId }
  }

  async steer(turnId: string, input: PromptInput): Promise<void> {
    if (this.agent?.steer === undefined) {
      throw new BridgeError(ErrorCodes.unsupportedCapability, 'steering is not supported')
    }
    if (this.activeTurnId !== turnId) {
      throw new BridgeError(ErrorCodes.turnNotFound, `turn ${turnId} is not active`)
    }
    await this.agent.steer(turnId, input)
  }

  async cancel(turnId: string): Promise<void> {
    if (this.activeTurnId !== turnId) {
      throw new BridgeError(ErrorCodes.turnNotFound, `turn ${turnId} is not active`)
    }
    if (this.agent === null) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session ${this.id} is not active`)
    }
    this.turnAborts.get(turnId)?.abort()
    this.turnAborts.delete(turnId)
    await this.agent.cancel(turnId)
  }

  async compact(): Promise<void> {
    if (this.agent?.compact === undefined) {
      throw new BridgeError(ErrorCodes.unsupportedCapability, 'compaction is not supported')
    }
    await this.agent.compact()
  }

  async listCommands(): Promise<CommandInfo[]> {
    if (this.closed || this.agent === null) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session ${this.id} is not active`)
    }
    if (this.agent.listCommands === undefined) return []
    return this.agent.listCommands()
  }

  async stopBackgroundTask(taskId?: string): Promise<void> {
    if (this.closed || this.agent === null) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session ${this.id} is not active`)
    }
    if (this.agent.stopBackgroundTask === undefined) {
      throw new BridgeError(ErrorCodes.unsupportedCapability, 'background task stop is not supported')
    }
    await this.agent.stopBackgroundTask(taskId)
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionModeResult> {
    if (this.closed || this.agent === null) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session ${this.id} is not active`)
    }
    if (!(this.adapter.permissionModes ?? ['ask', 'full-access']).includes(mode)) {
      throw new BridgeError(
        ErrorCodes.unsupportedCapability,
        `permission mode is not supported: ${mode}`,
      )
    }
    if (this.adapter.permissionModeControl !== 'adapter') {
      throw new BridgeError(
        ErrorCodes.unsupportedCapability,
        `permission mode is controlled by the host: ${mode}`,
      )
    }
    if (this.agent.setPermissionMode === undefined) {
      throw new BridgeError(ErrorCodes.unsupportedCapability, 'permission changes are not supported')
    }
    const result = await this.agent.setPermissionMode(mode)
    this.currentPermissionMode = result.mode
    return result
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.state = 'closing'
    for (const controller of this.turnAborts.values()) controller.abort()
    this.turnAborts.clear()
    this.abort.abort()
    try {
      await this.agent?.close()
    } catch (cause) {
      this.logger.warn(`session ${this.id} close failed`, { error: String(cause) })
    }
    this.state = 'closed'
    this.emit({ type: 'session.status', data: { state: 'closed' } })
  }

  private context(): SessionContext {
    return {
      sessionId: this.id,
      harness: this.harness,
      launch: this.currentLaunch ?? { cwd: process.cwd() },
      model: this.currentModel,
      effort: this.currentEffort,
      permissionMode: this.currentPermissionMode,
      options: this.currentOptions,
      signal: this.abort.signal,
      emit: (event) => this.handleAdapterEvent(event),
      log: (level, message, fields) => {
        this.logger[level](message, fields)
      },
      requestPermission: (params) => this.requestPermission(params),
      requestQuestion: (params) => this.requestQuestion(params),
      requestAuth: (message) => this.requestAuth(message),
    }
  }

  private currentLaunch: SessionContext['launch'] | undefined
  private currentModel: string | undefined
  private currentEffort: string | undefined
  private currentPermissionMode: PermissionMode | undefined
  private currentOptions: Record<string, unknown> = {}

  private handleAdapterEvent(event: AdapterEvent): void {
    if (event.type === 'turn.started') {
      // A provider may open an automatic turn (for example, a background task
      // wake) without a user prompt. Register it so its output can be emitted.
      if (event.turnId === undefined || this.turns.has(event.turnId)) return
      this.turns.set(event.turnId, { state: 'streaming', startedAt: Date.now() })
      if (this.activeTurnId === null) this.activeTurnId = event.turnId
      this.state = 'active'
      this.emit(event)
      return
    }
    const scoped = typeof event.data?.['agentId'] === 'string' && event.data['agentId'] !== ''
    if (durableEvents.has(event.type) || scoped) {
      // Task, subagent, and child-transcript rows outlive the main turn that
      // spawned them; do not drop them when that turn is already terminal.
      this.emit(event)
      return
    }
    if (turnScopedEvents.has(event.type) && event.turnId === undefined) {
      if (this.activeTurnId === null) {
        // A late adapter event after the turn ended. Do not attach it to the
        // next turn or leak it into the durable stream without a turn.
        this.logger.debug(`ignoring out-of-turn ${event.type} in session ${this.id}`)
        return
      }
      event = { ...event, turnId: this.activeTurnId }
    }
    if (event.turnId !== undefined) {
      const turn = this.turns.get(event.turnId)
      if (
        turn !== undefined
        && (turn.state === 'completed' || turn.state === 'failed' || turn.state === 'cancelled')
      ) {
        // Providers occasionally race a late delta or a second terminal event
        // after the turn already ended. Keep the durable stream idempotent.
        this.logger.debug(`ignoring ${event.type} for terminal turn ${event.turnId}`)
        return
      }
      if (turn !== undefined) {
        if (event.type === 'turn.completed') turn.state = 'completed'
        else if (event.type === 'turn.failed') turn.state = 'failed'
        else if (event.type === 'turn.cancelled') turn.state = 'cancelled'
        else if (turn.state === 'pending') turn.state = 'streaming'
      }
      if (terminalEvents.has(event.type)) {
        this.turnAborts.get(event.turnId)?.abort()
        this.turnAborts.delete(event.turnId)
      }
      if (terminalEvents.has(event.type) && this.activeTurnId === event.turnId) {
        this.activeTurnId = null
        this.state = 'active'
      }
    }
    this.emit(event)
  }

  private emit(event: AdapterEvent): void {
    this.seq += 1
    const payload: BridgeEvent = {
      sessionId: this.id,
      seq: this.seq,
      type: event.type,
      ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
      ...(event.data !== undefined ? { data: event.data } : {}),
    }
    this.logger.debug(`event ${this.id}/${this.seq} ${event.type}`)
    ;(this.emitSink ?? (() => {}))(payload)
  }

  private emitSink: ((event: BridgeEvent) => void) | undefined

  setEmitSink(sink: (event: BridgeEvent) => void): void {
    this.emitSink = sink
  }

  private async requestPermission(
    params: Omit<PermissionRequestParams, 'sessionId'>,
  ): Promise<PermissionDecision> {
    const requestId = params.requestId || `perm_${++this.requestCounter}`
    const turnId = params.turnId ?? this.activeTurnId ?? undefined
    const turn = turnId === undefined ? {} : { turnId }
    this.emit({
      type: 'permission.requested',
      ...turn,
      data: {
        requestId,
        title: params.title,
        ...(params.description === undefined ? {} : { description: params.description }),
        ...(params.command === undefined ? {} : { command: params.command }),
        ...(params.options === undefined ? {} : { options: params.options }),
      },
    })
    let result: unknown
    try {
      result = await this.host.request('permission.request', {
        ...params,
        requestId,
        sessionId: this.id,
      }, this.requestSignal(params.turnId))
    } catch (cause) {
      this.emit({ type: 'permission.resolved', ...turn, data: { requestId, cancelled: true } })
      throw cause
    }
    const decision = isRecord(result) ? result['decision'] : undefined
    if (decision !== 'allow' && decision !== 'always' && decision !== 'deny') {
      this.emit({ type: 'permission.resolved', ...turn, data: { requestId, cancelled: true } })
      throw internalError('invalid permission response')
    }
    this.emit({ type: 'permission.resolved', ...turn, data: { requestId, decision } })
    return { decision }
  }

  private async requestQuestion(
    params: Omit<QuestionRequestParams, 'sessionId'>,
  ): Promise<QuestionAnswer> {
    const requestId = params.requestId || `question_${++this.requestCounter}`
    const turnId = params.turnId ?? this.activeTurnId ?? undefined
    const turn = turnId === undefined ? {} : { turnId }
    this.emit({
      type: 'question.requested',
      ...turn,
      data: {
        requestId,
        question: params.question,
        options: params.options,
        ...(params.description === undefined ? {} : { description: params.description }),
        ...(params.multiple === undefined ? {} : { multiple: params.multiple }),
      },
    })
    let result: unknown
    try {
      result = await this.host.request('question.request', {
        ...params,
        requestId,
        sessionId: this.id,
      }, this.requestSignal(params.turnId))
    } catch (cause) {
      this.emit({ type: 'question.resolved', ...turn, data: { requestId, cancelled: true } })
      throw cause
    }
    const answers = isRecord(result) ? result['answers'] : undefined
    if (!Array.isArray(answers) || !answers.every((answer) => typeof answer === 'string')) {
      this.emit({ type: 'question.resolved', ...turn, data: { requestId, cancelled: true } })
      throw internalError('invalid question response')
    }
    this.emit({ type: 'question.resolved', ...turn, data: { requestId, answers } })
    return { answers }
  }

  private async requestAuth(message: string): Promise<void> {
    await this.host.request('auth.required', { sessionId: this.id, message }, this.abort.signal)
  }

  private requestSignal(turnId: string | undefined): AbortSignal {
    const activeTurn = turnId ?? this.activeTurnId ?? undefined
    if (activeTurn === undefined) return this.abort.signal
    const turn = this.turnAborts.get(activeTurn)
    return turn?.signal ?? this.abort.signal
  }
}

function providerError(cause: unknown): BridgeError {
  if (cause instanceof BridgeError) return cause
  return new BridgeError(
    ErrorCodes.providerExit,
    cause instanceof Error ? cause.message : String(cause),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
