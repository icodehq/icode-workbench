import { type ChildProcess } from 'node:child_process'
import { onLines } from '../../process/lines'
import { spawnCommand } from '../../process/command'
import type { AgentAdapter, AgentSession, SessionContext } from '../types'
import type {
  Capabilities,
  ModelOption,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../../protocol/types'

const capabilities: Capabilities = {
  prompt: true,
  steer: false,
  cancel: true,
  permissions: true,
  questions: true,
  images: false,
  models: false,
  resume: true,
  usage: true,
  compaction: false,
  subagents: false,
  commands: false,
}

interface PiRecord {
  type?: string
  id?: string | number
  command?: string
  success?: boolean
  error?: string
  data?: unknown
  message?: {
    role?: string
    content?: string | Array<{ type?: string; text?: string; thinking?: string }>
    usage?: unknown
    stopReason?: string
    errorMessage?: string
  }
  assistantMessageEvent?: {
    type?: string
    delta?: string
    contentIndex?: number
  }
  toolCallId?: string
  toolName?: string
  args?: unknown
  result?: unknown
  partialResult?: unknown
  isError?: boolean
  method?: string
  title?: string
  messageText?: string
  options?: string[]
  confirmed?: boolean
  value?: string
  willRetry?: boolean
  aborted?: boolean
  finalError?: string
}

interface Pending {
  command: string
  resolve: (value: PiRecord) => void
  reject: (error: Error) => void
}

export class PiAdapter implements AgentAdapter {
  readonly harness = 'pi' as const
  readonly version = 'pi-rpc'
  readonly permissionModes = [] as const
  readonly permissionModeControl = 'none' as const

  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession> {
    return PiSession.open(ctx, params)
  }

  async resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession> {
    return PiSession.open(ctx, params, params.providerHandle)
  }

  async listModels(): Promise<ModelOption[]> {
    return []
  }
}

class PiSession implements AgentSession {
  private readonly ctx: SessionContext
  private readonly child: ChildProcess
  private readonly pending: Pending[] = []
  private currentTurnId: string | null = null
  private handle: string | null = null
  private closed = false
  private turnCompleted = false
  private turnError: string | null = null
  private reasoningSequence = 0
  private settledTimer: NodeJS.Timeout | null = null

  get providerHandle(): string | null {
    return this.handle
  }

  private constructor(ctx: SessionContext, child: ChildProcess) {
    this.ctx = ctx
    this.child = child
    onLines(child.stdout!, (line) => this.handleLine(line))
    child.on('exit', (code) => this.fail(`Pi exited with code ${code ?? 'unknown'}`))
    child.on('error', (error) => this.fail(error.message))
    child.stderr?.on('data', (chunk: Buffer) => {
      this.ctx.emit({ type: 'log', data: { stream: 'stderr', text: chunk.toString() } })
    })
  }

  static async open(
    ctx: SessionContext,
    params: SessionCreateParams | SessionResumeParams,
    resume?: string,
  ): Promise<PiSession> {
    const program = params.launch.program ?? 'pi'
    const baseArgs = [...(params.launch.args ?? [])]
    if (!baseArgs.includes('--mode')) baseArgs.push('--mode', 'rpc')
    if (resume !== undefined && !baseArgs.includes('--session')) {
      baseArgs.push('--session', resume)
    }
    const child = spawnCommand(program, baseArgs, {
      cwd: params.launch.cwd,
      env: { ...process.env, ...(params.launch.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const session = new PiSession(ctx, child)
    let state: PiRecord
    try {
      state = await withTimeout(session.request('get_state'), 10_000, 'Pi did not report its state')
    } catch (cause) {
      child.kill('SIGTERM')
      throw cause
    }
    const data = isRecord(state.data) ? state.data : {}
    const sessionFile = data['sessionFile']
    const sessionId = data['sessionId']
    session.handle = typeof sessionFile === 'string'
      ? sessionFile
      : typeof sessionId === 'string'
        ? sessionId
        : null
    return session
  }

  async send(input: PromptInput, turnId: string): Promise<void> {
    this.currentTurnId = turnId
    this.turnCompleted = false
    this.turnError = null
    this.clearSettledTimer()
    const result = await this.request('prompt', { message: input.text })
    if (result.success === false) {
      this.currentTurnId = null
      this.ctx.emit({
        type: 'turn.failed',
        turnId,
        data: { reason: result.error ?? 'Pi refused the prompt' },
      })
    }
  }

  async cancel(turnId: string): Promise<void> {
    if (this.currentTurnId !== turnId) return
    this.currentTurnId = null
    this.clearSettledTimer()
    this.ctx.emit({ type: 'turn.cancelled', turnId })
    await this.request('abort').catch(() => undefined)
  }

  async close(): Promise<void> {
    this.closed = true
    this.clearSettledTimer()
    for (const pending of this.pending.splice(0)) {
      pending.reject(new Error('Pi session closed'))
    }
    this.child.kill('SIGTERM')
  }

  private request(command: string, params: Record<string, unknown> = {}): Promise<PiRecord> {
    if (this.closed) return Promise.reject(new Error('Pi session is closed'))
    return new Promise((resolve, reject) => {
      this.pending.push({ command, resolve, reject })
      this.write({ type: command, ...params })
    })
  }

  private write(record: Record<string, unknown>): void {
    if (this.closed) return
    this.child.stdin?.write(`${JSON.stringify(record)}\n`)
  }

  private handleLine(line: string): void {
    if (line.trim() === '') return
    let record: PiRecord
    try {
      record = JSON.parse(line) as PiRecord
    } catch {
      this.ctx.emit({ type: 'log', data: { stream: 'stdout', text: line } })
      return
    }
    if (record.type === 'response' && typeof record.command === 'string') {
      const index = this.pending.findIndex((entry) => entry.command === record.command)
      if (index >= 0) {
        const [pending] = this.pending.splice(index, 1)
        if (record.success === false) pending?.reject(new Error(record.error ?? `${record.command} failed`))
        else pending?.resolve(record)
      }
      return
    }
    this.handleEvent(record)
  }

  private handleEvent(record: PiRecord): void {
    const type = record.type
    if (type === 'message_update') {
      const update = record.assistantMessageEvent
      if (update?.type === 'text_delta' && update.delta !== undefined) {
        this.emit('message.delta', { text: update.delta })
      } else if (update?.type === 'thinking_delta' && update.delta !== undefined) {
        this.emit('reasoning.delta', { text: update.delta })
      }
      return
    }
    if (type === 'message_end' && record.message?.role === 'assistant') {
      if (record.message.usage !== undefined) {
        this.emit('usage.updated', { usage: record.message.usage })
      }
      if (record.message.stopReason === 'error') {
        this.turnError = record.message.errorMessage ?? 'Pi reported a provider error'
        return
      }
      this.turnError = null
      const reasoning = messageReasoning(record.message.content)
      if (reasoning.trim() !== '') {
        this.reasoningSequence += 1
        this.emit('reasoning.completed', {
          reasoningId: `reasoning:${this.currentTurnId ?? 'turn'}:${String(this.reasoningSequence)}`,
          text: reasoning,
        })
      }
      const text = messageText(record.message.content)
      if (text !== '') this.emit('message.completed', { text })
      return
    }
    if (type === 'tool_execution_start' && record.toolCallId !== undefined) {
      this.emit('tool.started', {
        toolCallId: record.toolCallId,
        name: record.toolName ?? 'tool',
        input: record.args ?? null,
      })
      return
    }
    if (type === 'tool_execution_update' && record.toolCallId !== undefined) {
      this.emit('tool.updated', {
        toolCallId: record.toolCallId,
        result: record.partialResult ?? record.result ?? null,
      })
      return
    }
    if (type === 'tool_execution_end' && record.toolCallId !== undefined) {
      this.emit('tool.completed', {
        toolCallId: record.toolCallId,
        isError: record.isError === true,
        result: record.result ?? null,
      })
      return
    }
    if (type === 'agent_settled') {
      this.clearSettledTimer()
      if (record.aborted === true) {
        this.cancelTurn()
        return
      }
      if (this.turnError !== null) {
        this.failTurn(this.turnError)
        return
      }
      this.completeTurn()
      return
    }
    if (type === 'agent_end') {
      if (record.willRetry === true) return
      this.scheduleSettledFallback()
      return
    }
    if (type === 'auto_retry_end') {
      if (record.success === false) {
        this.failTurn(record.finalError ?? record.error ?? 'Pi retry failed')
      } else {
        this.turnError = null
      }
      return
    }
    if (type === 'extension_ui_request' || type === 'confirm' || type === 'select' || type === 'input' || type === 'editor') {
      void this.handleDialog(record).catch((cause: unknown) => {
        if (this.closed) return
        this.ctx.emit({
          type: 'log',
          data: { stream: 'pi', text: `dialog failed: ${cause instanceof Error ? cause.message : String(cause)}` },
        })
      })
    }
  }

  private async handleDialog(record: PiRecord): Promise<void> {
    if (record.id === undefined) return
    if (record.method === 'confirm' || record.type === 'confirm') {
      const decision = await this.ctx.requestPermission({
        requestId: `pi_${String(record.id)}`,
        ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
        title: record.title ?? 'Allow this action?',
        ...(record.messageText === undefined ? {} : { description: record.messageText }),
        options: ['Yes', 'No'],
      })
      this.write({
        type: 'extension_ui_response',
        id: record.id,
        confirmed: decision.decision !== 'deny',
      })
      return
    }
    const options = (record.options ?? []).map((label) => ({ label }))
    const answer = await this.ctx.requestQuestion({
      requestId: `pi_${String(record.id)}`,
      ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
      question: record.title ?? 'Pi needs an answer',
      ...(record.messageText === undefined ? {} : { description: record.messageText }),
      options,
    })
    this.write({
      type: 'extension_ui_response',
      id: record.id,
      ...(record.method === 'select' || record.type === 'select'
        ? { value: answer.answers[0] ?? '' }
        : { value: answer.answers[0] ?? '' }),
    })
  }

  private scheduleSettledFallback(): void {
    if (this.currentTurnId === null || this.settledTimer !== null) return
    this.settledTimer = setTimeout(() => {
      this.settledTimer = null
      if (this.turnError !== null) this.failTurn(this.turnError)
      else this.completeTurn()
    }, 200)
    this.settledTimer.unref()
  }

  private clearSettledTimer(): void {
    if (this.settledTimer === null) return
    clearTimeout(this.settledTimer)
    this.settledTimer = null
  }

  private completeTurn(): void {
    if (this.currentTurnId === null || this.turnCompleted) return
    this.turnCompleted = true
    this.clearSettledTimer()
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason: 'end_turn' } })
  }

  private failTurn(reason: string): void {
    if (this.currentTurnId === null) return
    this.clearSettledTimer()
    this.turnCompleted = true
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.ctx.emit({ type: 'turn.failed', turnId, data: { reason } })
  }

  private cancelTurn(): void {
    if (this.currentTurnId === null) return
    this.clearSettledTimer()
    this.turnCompleted = true
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.ctx.emit({ type: 'turn.cancelled', turnId })
  }

  private fail(reason: string): void {
    if (this.closed) return
    this.closed = true
    this.clearSettledTimer()
    const turnId = this.currentTurnId ?? undefined
    this.currentTurnId = null
    for (const pending of this.pending.splice(0)) {
      pending.reject(new Error(reason))
    }
    this.ctx.emit({
      type: 'turn.failed',
      ...(turnId === undefined ? {} : { turnId }),
      data: { reason },
    })
  }

  private emit(type: Parameters<SessionContext['emit']>[0]['type'], data: Record<string, unknown>): void {
    if (this.closed) return
    this.ctx.emit({
      type,
      ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
      data,
    })
  }
}

type PiMessageContent = string | Array<{ type?: string; text?: string; thinking?: string }>

function messageText(content: PiMessageContent | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block) => typeof block.text === 'string' ? block.text : '').join('')
}

function messageReasoning(content: PiMessageContent | undefined): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'thinking' && typeof block.thinking === 'string')
    .map((block) => block.thinking)
    .join('\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
