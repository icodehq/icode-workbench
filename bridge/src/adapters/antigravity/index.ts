import type { ChildProcess } from 'node:child_process'
import { spawnCommand } from '../../process/command'
import { BridgeError, ErrorCodes } from '../../protocol/errors'
import type {
  Capabilities,
  EventType,
  LaunchSpec,
  ModelOption,
  PermissionDecision,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../../protocol/types'
import type { AgentAdapter, AgentSession, SessionContext } from '../types'
import { AcpClient, AcpRpcError, type AcpExitInfo } from './acp-client'
import { capReason } from './output-tail'
import {
  ANTIGRAVITY_AUTH_MESSAGE,
  ANTIGRAVITY_INITIALIZE_PARAMS,
  acpErrorText,
  isAntigravityAuthError,
  parseAntigravityInitialize,
  toAntigravityBridgeError,
  type AntigravityHandshake,
} from './handshake'
import {
  normalizeAntigravityToolState,
  normalizePermissionOptions,
  permissionOptionForDecision,
  permissionSecurityWarning,
  securityWarningFromMeta,
  type NormalizedToolState,
} from './normalize'

const capabilities: Capabilities = {
  prompt: true,
  steer: false,
  cancel: true,
  permissions: true,
  questions: true,
  images: false,
  models: true,
  resume: true,
  usage: true,
  compaction: false,
  subagents: false,
  commands: false,
  instructions: true,
}

export class AntigravityAdapter implements AgentAdapter {
  readonly harness = 'antigravity' as const
  readonly version = 'acp'
  readonly permissionModes = ['ask', 'full-access'] as const
  readonly permissionModeControl = 'host' as const

  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession> {
    return AntigravitySession.open(ctx, params)
  }

  async resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession> {
    return AntigravitySession.open(ctx, params, params.providerHandle)
  }

  async listModels(params: { launch?: LaunchSpec } = {}): Promise<ModelOption[]> {
    return listAntigravityModels(params.launch)
  }
}

interface TextBuffer {
  id: string | null
  text: string
}

interface AntigravityLaunch {
  program: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

class AntigravitySession implements AgentSession {
  private readonly ctx: SessionContext
  private readonly launch: AntigravityLaunch
  private client: AcpClient | null = null
  private restartClient: AcpClient | null = null
  private restartPromise: Promise<void> | null = null
  private handshake: AntigravityHandshake | null = null
  private sessionId: string | null = null
  private currentTurnId: string | null = null
  private message: TextBuffer | null = null
  private reasoning: TextBuffer | null = null
  private reasoningSequence = 0
  private readonly tools = new Map<string, NormalizedToolState>()
  private closed = false
  private closing = false
  private agentExited = false
  private exitReason: string | null = null
  private exitInfo: AcpExitInfo | null = null

  get providerHandle(): string | null {
    return this.sessionId
  }

  private constructor(ctx: SessionContext, launch: AntigravityLaunch) {
    this.ctx = ctx
    this.launch = launch
  }

  static async open(
    ctx: SessionContext,
    params: SessionCreateParams | SessionResumeParams,
    resume?: string,
  ): Promise<AntigravitySession> {
    const program = params.launch.program ?? 'agy'
    const args = [
      'acp',
      ...(params.permissionMode === 'full-access' ? ['--dangerously-skip-permissions'] : []),
      ...(params.launch.args ?? []),
    ]
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(params.launch.env ?? {}),
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    }
    const session = new AntigravitySession(ctx, {
      program,
      args,
      cwd: params.launch.cwd,
      env,
    })
    const client = session.createClient()
    session.client = client
    try {
      const initialized = await client.request('initialize', ANTIGRAVITY_INITIALIZE_PARAMS, {
        timeoutMs: 15_000,
      })
      const handshake = parseAntigravityInitialize(initialized)
      session.handshake = handshake
      if (resume === undefined) {
        const newParams: Record<string, unknown> = {
          cwd: params.launch.cwd,
          mcpServers: [],
        }
        if (typeof params.instructions === 'string' && params.instructions.trim() !== '') {
          newParams['_meta'] = {
            antigravity: { systemPrompt: { append: params.instructions } },
          }
        }
        const created = await client.request('session/new', newParams, { timeoutMs: 60_000 })
        const sessionId = isRecord(created) ? created['sessionId'] : undefined
        if (typeof sessionId !== 'string' || sessionId === '') {
          throw new BridgeError(
            ErrorCodes.providerExit,
            'Antigravity did not return a session id',
          )
        }
        session.sessionId = sessionId
      } else {
        await session.resumeWith(resume, client, handshake)
        session.sessionId = resume
      }
      return session
    } catch (cause) {
      if (session.client === client) session.client = null
      await client.close().catch(() => undefined)
      throw toAntigravityBridgeError(cause)
    }
  }

  private createClient(): AcpClient {
    let client: AcpClient
    client = new AcpClient({
      program: this.launch.program,
      args: this.launch.args,
      cwd: this.launch.cwd,
      env: this.launch.env,
      onNotification: (method, payload) => {
        if (this.client === client) this.handleNotification(method, payload)
      },
      onRequest: (method, payload) => {
        if (this.client !== client) {
          return Promise.reject(new AcpRpcError(-32601, `Method not found: ${method}`))
        }
        return this.handleServerRequest(method, payload)
      },
      onLog: (stream, text) => {
        if (this.client === client) this.handleLog(stream, text)
      },
      onExit: (reason, info) => {
        if (this.client === client) this.handleProcessExit(reason, info)
      },
    })
    return client
  }

  private async resumeWith(
    providerHandle: string,
    client: AcpClient,
    handshake: AntigravityHandshake | null,
    preferLoad = false,
  ): Promise<void> {
    const requestParams = {
      sessionId: providerHandle,
      cwd: this.launch.cwd,
      mcpServers: [],
    }
    if (!preferLoad && handshake?.resume === true) {
      try {
        await client.request('session/resume', requestParams, { timeoutMs: 60_000 })
        return
      } catch (cause) {
        if (
          !(cause instanceof AcpRpcError)
          || cause.code !== -32601
          || handshake.loadSession !== true
        ) {
          throw cause
        }
      }
    }
    if (handshake?.loadSession === true) {
      await client.request('session/load', requestParams, { timeoutMs: 60_000 })
      return
    }
    throw new BridgeError(
      ErrorCodes.providerVersion,
      'Antigravity ACP server does not support resuming sessions',
    )
  }

  async send(input: PromptInput, turnId: string): Promise<void> {
    if (this.closed || this.closing) {
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: this.exitReason ?? 'Antigravity session is closed' },
      })
      return
    }
    if (this.sessionId === null) {
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: 'Antigravity session is not ready' },
      })
      return
    }
    if (input.text.trim() === '') {
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: 'Antigravity does not support attachment-only prompts yet' },
      })
      return
    }
    if (this.agentExited || this.client === null || !this.client.alive) {
      const staleReason = this.exitReason
      try {
        await this.ensureLiveClient()
      } catch (cause) {
        const reason = restartFailureReason(staleReason, cause)
        this.ctx.log?.('warn', `antigravity restart failed: ${reason}`, {
          sessionId: this.ctx.sessionId,
        })
        this.ctx.emit({ type: 'turn.failed', turnId, data: { reason } })
        return
      }
    }
    if (this.closed || this.closing) {
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: this.exitReason ?? 'Antigravity session is closed' },
      })
      return
    }
    const client = this.client
    if (client === null || !client.alive) {
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: this.exitReason ?? 'Antigravity agent process is not running' },
      })
      return
    }
    this.currentTurnId = turnId
    this.resetTurnBuffers()
    try {
      const response = await client.request('session/prompt', {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: input.text }],
      })
      if (this.currentTurnId !== turnId) return
      const result = isRecord(response) ? response : {}
      const usage = result['usage']
      const stopReason = typeof result['stopReason'] === 'string'
        ? result['stopReason']
        : 'end_turn'
      this.flushReasoning()
      this.flushMessage()
      if (usage !== undefined && usage !== null) {
        this.ctx.emit({ type: 'usage.updated', turnId, data: { usage } })
      }
      this.currentTurnId = null
      this.resetTurnBuffers()
      if (this.closed || this.closing) return
      if (stopReason === 'cancelled') {
        this.ctx.emit({ type: 'turn.cancelled', turnId })
      } else {
        this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason } })
      }
    } catch (cause) {
      if (this.currentTurnId !== turnId) return
      this.flushReasoning()
      this.flushMessage()
      this.currentTurnId = null
      this.resetTurnBuffers()
      if (this.closed || this.closing) return
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: turnFailureReason(cause) },
      })
    }
  }

  async cancel(turnId: string): Promise<void> {
    if (this.currentTurnId !== turnId) return
    this.currentTurnId = null
    this.resetTurnBuffers()
    if (!this.closed && !this.closing && !this.agentExited && this.sessionId !== null) {
      this.client?.notify('session/cancel', { sessionId: this.sessionId })
    }
    if (!this.closed && !this.closing) {
      this.ctx.emit({ type: 'turn.cancelled', turnId })
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closing = true
    this.currentTurnId = null
    this.resetTurnBuffers()
    const pendingRestart = this.restartClient
    if (pendingRestart !== null) {
      this.restartClient = null
      await pendingRestart.close().catch(() => undefined)
    }
    const client = this.client
    const sessionId = this.sessionId
    if (
      client !== null
      && sessionId !== null
      && !this.agentExited
      && this.handshake?.close === true
    ) {
      await client
        .request('session/close', { sessionId }, { timeoutMs: 2_000 })
        .catch(() => undefined)
    }
    this.closed = true
    this.client = null
    if (client !== null) await client.close().catch(() => undefined)
  }

  private async ensureLiveClient(): Promise<void> {
    if (!this.agentExited && this.client !== null && this.client.alive) return
    if (this.restartPromise === null) {
      this.restartPromise = this.restart()
    }
    const pending = this.restartPromise
    try {
      await pending
    } finally {
      if (this.restartPromise === pending) this.restartPromise = null
    }
  }

  private async restart(): Promise<void> {
    if (this.closed || this.closing) throw new Error('Antigravity session is closed')
    const providerHandle = this.sessionId
    if (providerHandle === null) throw new Error('Antigravity session is not ready')
    const client = this.createClient()
    this.restartClient = client
    try {
      const initialized = await client.request('initialize', ANTIGRAVITY_INITIALIZE_PARAMS, {
        timeoutMs: 15_000,
      })
      if (this.closed || this.closing) throw new Error('Antigravity session is closed')
      const handshake = parseAntigravityInitialize(initialized)
      await this.resumeWith(providerHandle, client, handshake, true)
      if (this.closed || this.closing) throw new Error('Antigravity session is closed')
      if (!client.alive) {
        throw new Error(client.failureReason ?? 'Antigravity ACP connection closed')
      }
      if (this.restartClient === client) this.restartClient = null
      this.client = client
      this.handshake = handshake
      this.agentExited = false
      this.exitReason = null
      this.exitInfo = null
      this.ctx.log?.('info', 'antigravity process restarted', {
        sessionId: this.ctx.sessionId,
        providerHandle,
      })
      this.ctx.emit({
        type: 'session.status',
        data: { state: 'active', restarted: true },
      })
    } catch (cause) {
      if (this.restartClient === client) this.restartClient = null
      await client.close().catch(() => undefined)
      throw cause
    }
  }

  private handleLog(stream: 'stdout' | 'stderr', text: string): void {
    this.emit('log', { stream, text })
  }

  private handleProcessExit(reason: string, info: AcpExitInfo): void {
    if (this.closed || this.closing) return
    this.agentExited = true
    this.exitReason = reason
    this.exitInfo = info
    this.client = null
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.resetTurnBuffers()
    this.ctx.log?.('warn', `antigravity process exited: ${reason}`, {
      sessionId: this.ctx.sessionId,
      code: info.code,
      signal: info.signal,
      ...(turnId === null ? {} : { turnId }),
    })
    if (this.sessionId !== null) {
      this.ctx.emit({
        type: 'session.status',
        data: {
          state: 'agent_exited',
          reason,
          code: info.code,
          signal: info.signal,
        },
      })
    }
    if (turnId !== null) {
      this.ctx.emit({ type: 'turn.failed', turnId, data: { reason } })
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update' || !isRecord(params)) return
    const sessionId = params['sessionId']
    if (
      typeof sessionId === 'string'
      && this.sessionId !== null
      && sessionId !== this.sessionId
    ) {
      return
    }
    const update = params['update']
    if (!isRecord(update) || typeof update['sessionUpdate'] !== 'string') return
    switch (update['sessionUpdate']) {
      case 'agent_message_chunk':
        this.handleContentChunk(update, 'message')
        return
      case 'agent_thought_chunk':
        this.handleContentChunk(update, 'reasoning')
        return
      case 'tool_call':
        this.handleToolCall(update)
        return
      case 'tool_call_update':
        this.handleToolCallUpdate(update)
        return
      case 'plan':
        this.handlePlan(update)
        return
      default:
        // Unknown or advisory updates (usage_update, available_commands_update,
        // config_option_update, current_mode_update, ...) are tolerated.
        return
    }
  }

  private handleContentChunk(update: Record<string, unknown>, target: 'message' | 'reasoning'): void {
    if (this.currentTurnId === null) return
    const content = isRecord(update['content']) ? update['content'] : null
    if (content?.['type'] !== 'text' || typeof content['text'] !== 'string') return
    const text = content['text']
    if (text === '') return
    const messageId = typeof update['messageId'] === 'string' && update['messageId'] !== ''
      ? update['messageId']
      : null
    if (target === 'message') {
      if (
        this.message !== null
        && messageId !== null
        && this.message.id !== null
        && messageId !== this.message.id
      ) {
        this.flushMessage()
      }
      if (this.message === null) {
        this.message = { id: messageId, text: '' }
      } else if (this.message.id === null && messageId !== null) {
        this.message.id = messageId
      }
      this.message.text += text
      this.emit('message.delta', {
        text,
        ...(messageId === null ? {} : { messageId }),
      })
      return
    }
    if (
      this.reasoning !== null
      && messageId !== null
      && this.reasoning.id !== null
      && messageId !== this.reasoning.id
    ) {
      this.flushReasoning()
    }
    if (this.reasoning === null) {
      this.reasoning = { id: messageId, text: '' }
    } else if (this.reasoning.id === null && messageId !== null) {
      this.reasoning.id = messageId
    }
    this.reasoning.text += text
    this.emit('reasoning.delta', {
      text,
      ...(messageId === null ? {} : { messageId }),
    })
  }

  private handleToolCall(update: Record<string, unknown>): void {
    if (this.currentTurnId === null) return
    const state = normalizeAntigravityToolState(update)
    if (state.toolCallId === '') return
    this.tools.set(state.toolCallId, state)
    this.emit('tool.started', toolStartedData(state))
  }

  private handleToolCallUpdate(update: Record<string, unknown>): void {
    if (this.currentTurnId === null) return
    const toolCallId = typeof update['toolCallId'] === 'string' ? update['toolCallId'] : ''
    if (toolCallId === '') return
    const state = normalizeAntigravityToolState(update, this.tools.get(toolCallId))
    this.tools.set(toolCallId, state)
    if (state.status === 'completed' || state.status === 'failed') {
      this.emit('tool.completed', toolCompletedData(state))
      return
    }
    this.emit('tool.updated', toolUpdatedData(state))
  }

  private handlePlan(update: Record<string, unknown>): void {
    if (this.currentTurnId === null) return
    const entries = Array.isArray(update['entries']) ? update['entries'] : []
    const steps = entries.flatMap((entry) => {
      if (!isRecord(entry) || typeof entry['content'] !== 'string') return []
      return [{
        text: entry['content'],
        ...(typeof entry['status'] === 'string' ? { status: entry['status'] } : {}),
        ...(typeof entry['priority'] === 'string' ? { priority: entry['priority'] } : {}),
      }]
    })
    this.emit('plan.updated', { text: '', steps })
  }

  private async handleServerRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/request_permission') {
      return this.handlePermissionRequest(params)
    }
    throw new AcpRpcError(-32601, `Method not found: ${method}`)
  }

  private async handlePermissionRequest(params: unknown): Promise<unknown> {
    const cancelled = { outcome: { outcome: 'cancelled' } }
    if (!isRecord(params)) return cancelled
    const requestSessionId = params['sessionId']
    if (
      typeof requestSessionId === 'string'
      && this.sessionId !== null
      && requestSessionId !== this.sessionId
    ) {
      return cancelled
    }
    const toolCall = isRecord(params['toolCall']) ? params['toolCall'] : {}
    const toolCallId = typeof toolCall['toolCallId'] === 'string' ? toolCall['toolCallId'] : ''
    const options = normalizePermissionOptions(params['options'])
    if (toolCallId.startsWith('interaction_')) {
      return this.answerInteractionQuestion(toolCallId, toolCall, options)
    }
    const state = normalizeAntigravityToolState(toolCall)
    const warning = permissionSecurityWarning(options)
      ?? securityWarningFromMeta(params['_meta'])
      ?? securityWarningFromMeta(toolCall['_meta'])
    const allowAlways = options.some((option) => option.kind === 'allow_always')
    const title = state.title
      ?? (typeof toolCall['name'] === 'string' && toolCall['name'] !== '' ? toolCall['name'] : undefined)
      ?? 'Allow this action?'
    let decision: PermissionDecision
    try {
      decision = await this.ctx.requestPermission({
        requestId: `antigravity_${state.toolCallId || String(toolCallId || 'permission')}`,
        ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
        title,
        ...(warning === undefined ? {} : { description: warning, severity: 'warning' as const }),
        ...(state.command === undefined ? {} : { command: state.command }),
        ...(state.path === undefined ? {} : { path: state.path }),
        ...(state.diff === undefined ? {} : { diff: state.diff }),
        ...(allowAlways ? { allowAlways: true } : {}),
        ...(options.length === 0 ? {} : { options: options.map((option) => option.name) }),
      })
    } catch (cause) {
      this.emit('log', {
        stream: 'antigravity',
        text: `permission request failed: ${errorMessage(cause)}`,
      })
      return cancelled
    }
    const option = permissionOptionForDecision(options, decision.decision)
    if (option === undefined) return cancelled
    return { outcome: { outcome: 'selected', optionId: option.optionId } }
  }

  private async answerInteractionQuestion(
    toolCallId: string,
    toolCall: Record<string, unknown>,
    options: ReturnType<typeof normalizePermissionOptions>,
  ): Promise<unknown> {
    const cancelled = { outcome: { outcome: 'cancelled' } }
    if (options.length === 0) return cancelled
    const question = typeof toolCall['title'] === 'string' && toolCall['title'].trim() !== ''
      ? toolCall['title']
      : 'Antigravity needs an answer'
    try {
      const answer = await this.ctx.requestQuestion({
        requestId: `antigravity_${toolCallId}`,
        ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
        question,
        options: options.map((option) => ({ label: option.name })),
        multiple: false,
        allowOther: false,
      })
      const [reply] = answer.answers
      const selected = options.find((option) => option.name === reply || option.optionId === reply)
      if (selected === undefined) return cancelled
      return { outcome: { outcome: 'selected', optionId: selected.optionId } }
    } catch (cause) {
      this.emit('log', {
        stream: 'antigravity',
        text: `question request failed: ${errorMessage(cause)}`,
      })
      return cancelled
    }
  }

  private flushMessage(): void {
    const message = this.message
    this.message = null
    if (message === null || message.text === '' || this.currentTurnId === null) return
    this.emit('message.completed', {
      text: message.text,
      ...(message.id === null ? {} : { messageId: message.id }),
    })
  }

  private flushReasoning(): void {
    const reasoning = this.reasoning
    this.reasoning = null
    if (reasoning === null || reasoning.text === '' || this.currentTurnId === null) return
    this.reasoningSequence += 1
    this.emit('reasoning.completed', {
      reasoningId: `reasoning:${this.currentTurnId}:${String(this.reasoningSequence)}`,
      text: reasoning.text,
    })
  }

  private resetTurnBuffers(): void {
    this.message = null
    this.reasoning = null
    this.reasoningSequence = 0
    this.tools.clear()
  }

  private emit(type: EventType, data: Record<string, unknown>): void {
    if (this.closed || this.closing) return
    this.ctx.emit({
      type,
      ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
      data,
    })
  }
}

function toolStartedData(state: NormalizedToolState): Record<string, unknown> {
  return {
    toolCallId: state.toolCallId,
    name: state.name,
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.kind === undefined ? {} : { kind: state.kind }),
    ...(state.status === undefined ? {} : { status: state.status }),
    input: state.input,
    ...(state.command === undefined ? {} : { command: state.command }),
    ...(state.cwd === undefined ? {} : { cwd: state.cwd }),
    ...(state.path === undefined ? {} : { path: state.path }),
    ...(state.diff === undefined ? {} : { diff: state.diff }),
  }
}

function toolUpdatedData(state: NormalizedToolState): Record<string, unknown> {
  return {
    toolCallId: state.toolCallId,
    name: state.name,
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.status === undefined ? {} : { status: state.status }),
    input: state.input,
    ...(state.result === undefined ? {} : { result: state.result }),
    ...(state.output === undefined ? {} : { output: state.output }),
    ...(state.stdout === undefined ? {} : { stdout: state.stdout }),
    ...(state.exitCode === undefined ? {} : { exitCode: state.exitCode }),
    ...(state.command === undefined ? {} : { command: state.command }),
    ...(state.cwd === undefined ? {} : { cwd: state.cwd }),
    ...(state.path === undefined ? {} : { path: state.path }),
    ...(state.diff === undefined ? {} : { diff: state.diff }),
  }
}

function toolCompletedData(state: NormalizedToolState): Record<string, unknown> {
  return {
    ...toolUpdatedData(state),
    isError: state.status === 'failed',
  }
}

function restartFailureReason(original: string | null, cause: unknown): string {
  const detail = original ?? 'Antigravity process exited'
  return capReason(`${detail}; Antigravity restart failed: ${errorMessage(cause)}`)
}

function turnFailureReason(cause: unknown): string {
  if (cause instanceof BridgeError) return cause.message
  if (cause instanceof AcpRpcError) {
    if (isAntigravityAuthError(cause)) return ANTIGRAVITY_AUTH_MESSAGE
    return acpErrorText(cause)
  }
  return errorMessage(cause)
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Parses `agy models`: one `<id>\t<name>` pair per line. */
export function parseAntigravityModelListing(stdout: string): ModelOption[] {
  const seen = new Set<string>()
  const models: ModelOption[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const fields = line.split('\t').map((field) => field.trim())
    if (fields.length !== 2) continue
    const [id, label] = fields
    if (id === undefined || label === undefined || id === '' || label === '') continue
    if (seen.has(id)) continue
    seen.add(id)
    models.push({ id, label })
  }
  return models
}

async function listAntigravityModels(launch: LaunchSpec | undefined): Promise<ModelOption[]> {
  const program = launch?.program ?? 'agy'
  const cwd = launch?.cwd ?? process.cwd()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(launch?.env ?? {}),
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  }
  let child: ChildProcess
  try {
    child = spawnCommand(program, ['models'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (cause) {
    logModelsWarning(`models command failed: ${errorMessage(cause)}`)
    return []
  }
  return await new Promise<ModelOption[]>((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (models: ModelOption[]): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(models)
    }
    timer = setTimeout(() => {
      logModelsWarning(`${program} models timed out`)
      try {
        child.kill('SIGTERM')
      } catch {
        // Already gone.
      }
      finish([])
    }, 15_000)
    timer.unref()
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 1_048_576) stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 65_536) stderr += chunk.toString()
    })
    child.on('error', (error) => {
      logModelsWarning(`models command failed: ${error.message}`)
      finish([])
    })
    child.on('close', (code) => {
      if (settled) return
      const output = `${stdout}\n${stderr}`
      if (/please sign in|authentication required|not signed in|login required/i.test(output)) {
        logModelsWarning('models unavailable: Antigravity CLI is not signed in')
        finish([])
        return
      }
      if (code !== 0) {
        const detail = stderr.trim()
        logModelsWarning(
          `models command exited with code ${code ?? 'unknown'}${detail === '' ? '' : `: ${detail}`}`,
        )
        finish([])
        return
      }
      finish(parseAntigravityModelListing(stdout))
    })
  })
}

function logModelsWarning(message: string): void {
  process.stderr.write(`antigravity: ${message}\n`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
