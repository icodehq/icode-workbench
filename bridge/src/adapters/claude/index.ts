import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import {
  query,
  type Options as ClaudeOptions,
  type PermissionMode as ClaudePermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions as ClaudeSpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import { spawnCommand } from '../../process/command'
import { ClaudeWork } from './claude-work'
import { claudeToolResultForBlock, fileChangesFromClaudeToolResult } from './edit-result'
import type {
  AgentAdapter,
  AgentSession,
  SessionContext,
} from '../types'
import type {
  Capabilities,
  CommandInfo,
  ModelOption,
  PermissionMode,
  PermissionModeResult,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../../protocol/types'

const capabilities: Capabilities = {
  prompt: true,
  steer: true,
  cancel: true,
  permissions: true,
  questions: false,
  images: true,
  models: false,
  resume: true,
  usage: true,
  compaction: false,
  subagents: true,
  commands: true,
  instructions: true,
}

const permissionModes: readonly PermissionMode[] = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
]

const claudePermissionModes: Record<PermissionMode, ClaudePermissionMode> = {
  ask: 'default',
  'accept-edits': 'acceptEdits',
  auto: 'auto',
  'full-access': 'bypassPermissions',
}

const fromClaudePermissionMode: Record<string, PermissionMode> = {
  default: 'ask',
  acceptEdits: 'accept-edits',
  auto: 'auto',
  bypassPermissions: 'full-access',
}

export class ClaudeAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'claude-agent-sdk'
  readonly permissionModes = permissionModes
  readonly permissionModeControl = 'adapter' as const

  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession> {
    return ClaudeSession.open(ctx, params)
  }

  async resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession> {
    return ClaudeSession.open(ctx, params, params.providerHandle)
  }

  async listModels(): Promise<ModelOption[]> {
    return []
  }
}

class ClaudeSession implements AgentSession {
  private readonly ctx: SessionContext
  private readonly queue = new PromptQueue()
  private readonly abort = new AbortController()
  private permissionMode: PermissionMode
  private sessionId: string | null = null
  private query: Query | null = null
  private currentTurnId: string | null = null
  private sawTextDelta = false
  private sawThinkingDelta = false
  private thinkingOpen = false
  private thinkingText = ''
  private thinkingSequence = 0
  private compacting = false
  private compactSucceeded = false
  private compactReported = false
  private lastTurnId: string | null = null
  private autoTurnSequence = 0
  // A resumed adapter starts counting from one again; the nonce keeps wake-up
  // turns distinct from turns persisted by earlier incarnations of the session.
  private readonly autoTurnNonce = randomUUID().slice(0, 8)
  private readonly work: ClaudeWork
  private closed = false

  get providerHandle(): string | null {
    return this.sessionId
  }

  private constructor(ctx: SessionContext) {
    this.ctx = ctx
    this.permissionMode = ctx.permissionMode ?? 'ask'
    this.work = new ClaudeWork((event) => this.ctx.emit(event))
  }

  static async open(
    ctx: SessionContext,
    params: SessionCreateParams | SessionResumeParams,
    resume?: string,
  ): Promise<ClaudeSession> {
    const session = new ClaudeSession(ctx)
    const permissionMode = claudePermissionModes[session.permissionMode]
    const model = params.model ?? argumentValue(params.launch.args, '--model')
    const options: ClaudeOptions = {
      cwd: params.launch.cwd,
      env: mergeEnv(params.launch.env),
      abortController: session.abort,
      includePartialMessages: true,
      permissionMode,
      ...(permissionMode === 'bypassPermissions'
        ? { allowDangerouslySkipPermissions: true }
        : {}),
      ...(model === undefined ? {} : { model }),
      ...(resume === undefined ? {} : { resume }),
      ...(params.instructions === undefined || params.instructions.trim() === ''
        ? {}
        : {
            systemPrompt: {
              type: 'preset' as const,
              preset: 'claude_code' as const,
              append: params.instructions,
              snapshot: true,
            },
          }),
      forwardSubagentText: true,
      perTaskStopAffordance: true,
      // A bundled bridge cannot resolve the SDK's platform package relative to
      // its own module graph, so use the host-resolved CLI path when supplied.
      ...(params.launch.program === undefined
        ? {}
        : { pathToClaudeCodeExecutable: params.launch.program }),
      // npm installs Claude Code as a .cmd shim on Windows, which Node cannot
      // spawn directly. The shared command helper resolves the shim (or runs it
      // through cmd.exe) instead of failing with EINVAL.
      ...(process.platform === 'win32'
        ? {
            spawnClaudeCodeProcess: (spec: ClaudeSpawnOptions): SpawnedProcess =>
              spawnCommand(spec.command, spec.args, {
                cwd: spec.cwd,
                env: spec.env,
                signal: spec.signal,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
              }) as unknown as SpawnedProcess,
          }
        : {}),
      canUseTool: (toolName, input, options) => session.onPermission(toolName, input, options),
    }
    session.query = query({ prompt: session.queue, options })
    void session.consume()
    await session.waitForInit(5_000)
    return session
  }

  async send(input: PromptInput, turnId: string): Promise<void> {
    if (this.closed) throw new Error('Claude session is closed')
    this.currentTurnId = turnId
    this.lastTurnId = turnId
    this.work.noteTurn(turnId)
    this.resetStreamState()
    const content = this.contentFor(input)
    this.queue.push({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
    })
  }

  private contentFor(input: PromptInput): any {
    const attachments = input.attachments ?? []
    if (attachments.length === 0) return input.text
    const blocks: Array<Record<string, unknown>> = attachments.map((path) => ({
      type: 'image',
      source: {
        type: 'base64',
        media_type: attachmentMime(path),
        data: readFileSync(path).toString('base64'),
      },
    }))
    if (input.text !== '') blocks.push({ type: 'text', text: input.text })
    return blocks
  }

  async steer(turnId: string, input: PromptInput): Promise<void> {
    if (this.closed) throw new Error('Claude session is closed')
    if (this.currentTurnId !== turnId) throw new Error(`turn ${turnId} is not active`)
    this.queue.push({
      type: 'user',
      message: { role: 'user', content: input.text },
      parent_tool_use_id: null,
    })
  }

  async listCommands(): Promise<CommandInfo[]> {
    if (this.query === null || this.closed) return []
    const commands = await this.query.supportedCommands()
    return commands
      .filter((command) => command.name !== '')
      .map((command) => ({
        name: command.name,
        ...(command.description === '' ? {} : { description: command.description }),
        kind: 'command' as const,
        ...(command.argumentHint === '' ? {} : { argumentHint: command.argumentHint }),
        ...(command.aliases === undefined || command.aliases.length === 0
          ? {}
          : { aliases: command.aliases }),
        ...(command.builtin === true ? { builtin: true } : {}),
      }))
  }

  async cancel(turnId: string): Promise<void> {
    if (this.currentTurnId !== turnId) return
    this.currentTurnId = null
    this.ctx.emit({ type: 'turn.cancelled', turnId })
    try {
      await this.query?.interrupt()
    } catch {
      // The query may have already ended.
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionModeResult> {
    const requested = claudePermissionModes[mode]
    const result = await this.query?.setPermissionMode(requested)
    const effective = result?.mode === undefined
      ? mode
      : fromClaudePermissionMode[result.mode] ?? mode
    this.permissionMode = effective
    return { mode: effective, applied: effective === mode }
  }

  async stopBackgroundTask(taskId?: string): Promise<void> {
    if (this.closed || this.query === null) throw new Error('Claude session is closed')
    const ids = taskId !== undefined && taskId !== '' ? [taskId] : this.work.liveTaskIds()
    if (ids.length === 0) return
    const errors: unknown[] = []
    let succeeded = 0
    for (const id of ids) {
      try {
        await this.query.stopTask(id)
        succeeded += 1
      } catch (cause) {
        errors.push(cause)
      }
    }
    if (errors.length > 0 && (taskId !== undefined || succeeded === 0)) {
      throw errors[0]
    }
  }

  private resetStreamState(): void {
    this.sawTextDelta = false
    this.sawThinkingDelta = false
    this.thinkingOpen = false
    this.thinkingText = ''
    this.compacting = false
    this.compactSucceeded = false
    this.compactReported = false
  }

  /**
   * Translate Claude's local `/compact` frames. Compaction produces no
   * assistant message, so without these the transcript goes silent after the
   * command.
   */
  private handleCompactionSystem(message: Record<string, any>): boolean {
    const subtype = message.subtype
    if (subtype === 'status') {
      const result = message.compact_result ?? message.compactResult
      if (message.status === 'compacting') {
        this.compactSucceeded = false
        this.compactReported = false
        this.setCompacting(true)
      } else if (result === 'success') {
        this.setCompacting(false)
        if (!this.compactReported) this.compactSucceeded = true
      } else if (result === 'failed') {
        this.setCompacting(false)
        if (!this.compactReported) {
          this.compactReported = true
          const compactError = message.compact_error ?? message.compactError
          const error = typeof compactError === 'string' && compactError !== ''
            ? compactError
            : undefined
          this.emitCompactionEvent('context.compact_failed', error === undefined ? {} : { error })
        }
      }
      return true
    }
    if (subtype === 'compact_boundary') {
      this.setCompacting(false)
      if (!this.compactReported) {
        this.compactReported = true
        this.compactSucceeded = false
        // Stream frames use the SDK's snake_case metadata; transcript-shaped
        // frames use camelCase.
        const metadata = (message.compact_metadata ?? message.compactMetadata) as Record<string, any> | undefined
        const trigger = metadata?.trigger === 'auto' ? 'auto' : 'manual'
        const preTokens = finiteNumber(metadata?.pre_tokens ?? metadata?.preTokens)
        const postTokens = finiteNumber(metadata?.post_tokens ?? metadata?.postTokens)
        const durationMs = finiteNumber(metadata?.duration_ms ?? metadata?.durationMs)
        this.emitCompactionEvent('context.compacted', {
          trigger,
          ...(preTokens === undefined ? {} : { preTokens }),
          ...(postTokens === undefined ? {} : { postTokens }),
          ...(durationMs === undefined ? {} : { durationMs }),
        })
      }
      return true
    }
    return false
  }

  private setCompacting(active: boolean): void {
    if (this.compacting === active) return
    this.compacting = active
    this.emitCompactionEvent('context.compacting', { active })
  }

  private emitCompactionEvent(
    type: 'context.compacting' | 'context.compacted' | 'context.compact_failed',
    data: Record<string, unknown>,
  ): void {
    const turnId = this.currentTurnId ?? this.lastTurnId
    this.ctx.emit({
      type,
      ...(turnId === null || turnId === '' ? {} : { turnId }),
      data,
    })
  }

  private ensureAutoTurn(): string {
    if (this.currentTurnId !== null) return this.currentTurnId
    this.autoTurnSequence += 1
    const turnId = `auto_${this.sessionId ?? 'session'}_${this.autoTurnNonce}_${String(this.autoTurnSequence)}`
    this.currentTurnId = turnId
    this.lastTurnId = turnId
    this.resetStreamState()
    this.work.noteTurn(turnId)
    this.ctx.emit({ type: 'turn.started', turnId, data: { auto: true } })
    return turnId
  }

  async close(): Promise<void> {
    this.closed = true
    this.queue.close()
    this.abort.abort()
    try {
      await this.query?.return(undefined)
    } catch {
      // Best effort.
    }
  }

  private waitForInit(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const startedAt = Date.now()
      const check = (): void => {
        if (this.sessionId !== null || Date.now() - startedAt >= timeoutMs) {
          resolve()
          return
        }
        const timer = setTimeout(check, 20)
        timer.unref()
      }
      check()
    })
  }

  private async consume(): Promise<void> {
    if (this.query === null) return
    try {
      for await (const message of this.query) {
        this.handleMessage(message)
      }
    } catch (cause) {
      if (!this.closed) {
        const turnId = this.currentTurnId ?? undefined
        this.currentTurnId = null
        this.ctx.emit({
          type: 'turn.failed',
          ...(turnId === undefined ? {} : { turnId }),
          data: { reason: cause instanceof Error ? cause.message : String(cause) },
        })
      }
    }
  }

  private handleMessage(message: SDKMessage): void {
    const raw = message as unknown as Record<string, any>
    if (message.type === 'system' && message.subtype === 'init') {
      // Claude emits `init` at the start of every turn, not once per process.
      // Background task records span turns, so keep their identity unless the
      // provider session itself changed.
      const nextSessionId = message.session_id
      if (this.sessionId !== null && this.sessionId !== nextSessionId) {
        this.work.reset()
      }
      this.sessionId = nextSessionId
      this.work.noteTurn(this.currentTurnId)
      this.ctx.emit({
        type: 'session.status',
        data: { state: 'active', providerHandle: message.session_id },
      })
      return
    }
    if (message.type === 'system' && this.work.observeSystem(raw)) {
      return
    }
    if (message.type === 'system' && this.handleCompactionSystem(raw)) {
      return
    }
    const parentToolUseId = typeof raw['parent_tool_use_id'] === 'string'
      && raw['parent_tool_use_id'] !== ''
      ? raw['parent_tool_use_id'] as string
      : null
    if (
      parentToolUseId !== null
      && (message.type === 'stream_event' || message.type === 'assistant' || message.type === 'user')
    ) {
      this.work.observeChildMessage(raw, parentToolUseId, this.currentTurnId)
      return
    }
    if (message.type === 'stream_event') {
      const event = message.event
      this.ensureAutoTurn()
      if (event.type === 'content_block_start') {
        if (event.content_block.type === 'thinking') {
          this.thinkingOpen = true
          this.thinkingText = ''
        }
        return
      }
      if (event.type === 'content_block_stop') {
        if (this.thinkingOpen) {
          this.thinkingOpen = false
          this.emitReasoningCompleted(this.thinkingText)
          this.thinkingText = ''
        }
        return
      }
      if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          this.sawTextDelta = true
          this.ctx.emit({
            type: 'message.delta',
            ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
            data: { text: event.delta.text },
          })
        } else if (event.delta.type === 'thinking_delta') {
          this.sawThinkingDelta = true
          if (!this.thinkingOpen) {
            this.thinkingOpen = true
            this.thinkingText = ''
          }
          this.thinkingText += event.delta.thinking
          this.ctx.emit({
            type: 'reasoning.delta',
            ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
            data: { text: event.delta.thinking },
          })
        }
      }
      return
    }
    if (message.type === 'assistant') {
      const turnId = this.ensureAutoTurn()
      const content = message.message.content
      if (typeof content === 'string') {
        if (content !== '') {
          this.ctx.emit({
            type: 'message.completed',
            turnId,
            data: { messageId: message.uuid, text: content },
          })
        }
        this.sawThinkingDelta = false
        return
      }
      const messageText = content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
      if (messageText !== '') {
        this.ctx.emit({
          type: 'message.completed',
          turnId,
          data: { messageId: message.uuid, text: messageText },
        })
      }
      for (const block of content) {
        if (block.type === 'tool_use') {
          this.ctx.emit({
            type: 'tool.started',
            turnId,
            data: { toolCallId: block.id, name: block.name, input: block.input },
          })
          this.work.observeMainToolUse(turnId, block as unknown as Record<string, any>)
        } else if (block.type === 'text' && !this.sawTextDelta) {
          this.ctx.emit({
            type: 'message.delta',
            turnId,
            data: { text: block.text },
          })
        } else if (block.type === 'thinking' && !this.sawThinkingDelta) {
          this.ctx.emit({
            type: 'reasoning.delta',
            turnId,
            data: { text: block.thinking },
          })
          this.emitReasoningCompleted(block.thinking)
        }
      }
      this.sawThinkingDelta = false
      return
    }
    if (message.type === 'user') {
      const turnId = this.currentTurnId ?? undefined
      const content = message.message.content
      if (typeof content === 'string') return
      const toolResultCount = content.filter((block) => block.type === 'tool_result').length
      let toolResultIndex = 0
      for (const block of content) {
        if (block.type === 'tool_result') {
          const resultIndex = toolResultIndex
          toolResultIndex += 1
          const isError = block.is_error === true
          this.ctx.emit({
            type: 'tool.completed',
            ...(turnId === undefined ? {} : { turnId }),
            data: {
              toolCallId: block.tool_use_id,
              isError,
              result: typeof block.content === 'string' ? block.content : '',
            },
          })
          if (!isError) {
            const structured = claudeToolResultForBlock(raw, toolResultCount, resultIndex)
            for (const change of fileChangesFromClaudeToolResult(structured)) {
              this.ctx.emit({
                type: 'file.changed',
                ...(turnId === undefined ? {} : { turnId }),
                data: { toolCallId: block.tool_use_id, ...change },
              })
            }
          }
          this.work.observeMainToolResult(
            turnId ?? this.lastTurnId ?? '',
            block.tool_use_id,
            block.content,
            isError,
          )
        }
      }
      return
    }
    if (message.type === 'result') {
      const turnId = this.currentTurnId ?? undefined
      // A stopped or interrupted turn can end with the thinking block open.
      if (this.thinkingOpen) {
        this.thinkingOpen = false
        this.emitReasoningCompleted(this.thinkingText)
        this.thinkingText = ''
      }
      this.currentTurnId = null
      this.work.noteTurn(null)
      if (this.compactSucceeded && !this.compactReported) {
        // Newer CLIs pair a status frame with a compact boundary; keep older
        // ones that only report success visible when the turn settles.
        this.compactReported = true
        this.ctx.emit({
          type: 'context.compacted',
          ...(turnId === undefined ? {} : { turnId }),
          data: {},
        })
      }
      this.ctx.emit({
        type: 'usage.updated',
        ...(turnId === undefined ? {} : { turnId }),
        data: { usage: message.usage },
      })
      if (message.subtype === 'success') {
        this.ctx.emit({
          type: 'turn.completed',
          ...(turnId === undefined ? {} : { turnId }),
          data: { stopReason: message.stop_reason ?? 'end_turn', costUsd: message.total_cost_usd },
        })
      } else {
        this.ctx.emit({
          type: 'turn.failed',
          ...(turnId === undefined ? {} : { turnId }),
          data: { reason: message.errors.join(' · ') || message.subtype },
        })
      }
      this.resetStreamState()
    }
  }

  /** Journal a thinking block so the finished thought survives the turn. */
  private emitReasoningCompleted(text: string): void {
    if (text.trim() === '') return
    this.thinkingSequence += 1
    this.ctx.emit({
      type: 'reasoning.completed',
      ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
      data: {
        reasoningId: `thinking:${this.sessionId ?? 'pending'}:${String(this.thinkingSequence)}`,
        text,
      },
    })
  }

  private async onPermission(
    toolName: string,
    input: Record<string, unknown>,
    options: {
      signal: AbortSignal
      suggestions?: unknown
      title?: string
      decisionReason?: string
    },
  ): Promise<PermissionResult> {
    const turnId = this.currentTurnId ?? undefined
    const command = typeof input['command'] === 'string' ? input['command'] : undefined
    const decision = await this.ctx.requestPermission({
      requestId: `claude_${toolName}_${Date.now()}`,
      ...(turnId === undefined ? {} : { turnId }),
      title: options.title ?? `Allow ${toolName}?`,
      ...(options.decisionReason === undefined ? {} : { description: options.decisionReason }),
      ...(command === undefined ? {} : { command }),
      options: ['Allow once', 'Always allow', 'Deny'],
    })
    if (decision.decision === 'deny') {
      return { behavior: 'deny', message: 'The user denied this tool call.' }
    }
    const updatedPermissions = decision.decision === 'always'
      ? options.suggestions as PermissionUpdate[] | undefined
      : undefined
    return {
      behavior: 'allow',
      ...(updatedPermissions === undefined ? {} : { updatedPermissions }),
    }
  }
}

function mergeEnv(overrides: Record<string, string> | undefined): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  return { ...env, ...(overrides ?? {}) }
}

function argumentValue(args: string[] | undefined, flag: string): string | undefined {
  if (args === undefined) return undefined
  const index = args.indexOf(flag)
  if (index < 0) return undefined
  return args[index + 1]
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Async prompt stream consumed by the Claude Agent SDK. */
class PromptQueue implements AsyncIterable<SDKUserMessage> {  private readonly values: SDKUserMessage[] = []
  private readonly waiters: Array<(value: IteratorResult<SDKUserMessage>) => void> = []
  private closed = false

  push(value: SDKUserMessage): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter({ value, done: false })
      return
    }
    this.values.push(value)
  }

  close(): void {
    this.closed = true
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const value = this.values.shift()
        if (value !== undefined) return Promise.resolve({ value, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.waiters.push(resolve))
      },
    }
  }
}

function attachmentMime(path: string): string {
  switch (extname(path).toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    default: return 'application/octet-stream'
  }
}
