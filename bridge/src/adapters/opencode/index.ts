import { type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { createOpencodeClient } from '@opencode-ai/sdk'
import { spawnCommand } from '../../process/command'
import type { AgentAdapter, AgentSession, SessionContext } from '../types'
import type {
  Capabilities,
  CommandInfo,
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
  questions: false,
  images: true,
  models: false,
  resume: true,
  usage: false,
  compaction: true,
  subagents: false,
  commands: true,
}

export class OpencodeAdapter implements AgentAdapter {
  readonly harness = 'opencode' as const
  readonly version = 'opencode-sdk'
  readonly permissionModes = ['ask', 'full-access'] as const
  readonly permissionModeControl = 'host' as const

  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession> {
    return OpencodeSession.open(ctx, params)
  }

  async resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession> {
    return OpencodeSession.open(ctx, params, params.providerHandle)
  }

  async listModels(): Promise<ModelOption[]> {
    return []
  }
}

class OpencodeSession implements AgentSession {
  private readonly ctx: SessionContext
  private readonly server: ChildProcess
  private readonly client: ReturnType<typeof createOpencodeClient>
  private readonly sessionId: string
  private readonly cwd: string
  private currentTurnId: string | null = null
  private currentMessageId: string | null = null
  private assistantText = ''
  private closed = false
  private turnCompleted = false
  private abortController: AbortController | null = null
  private commandNames: Set<string> | null = null
  private readonly reasoningParts = new Map<string, { text: string }>()

  get providerHandle(): string | null {
    return this.sessionId
  }

  private constructor(
    ctx: SessionContext,
    server: ChildProcess,
    client: ReturnType<typeof createOpencodeClient>,
    sessionId: string,
    cwd: string,
  ) {
    this.ctx = ctx
    this.server = server
    this.client = client
    this.sessionId = sessionId
    this.cwd = cwd
    server.on('exit', (code) => this.fail(`OpenCode server exited with code ${code ?? 'unknown'}`))
    void this.consumeEvents()
  }

  static async open(
    ctx: SessionContext,
    params: SessionCreateParams | SessionResumeParams,
    resume?: string,
  ): Promise<OpencodeSession> {
    const port = await freePort()
    const program = params.launch.program ?? 'opencode'
    const args = [...(params.launch.args ?? []), 'serve', `--hostname=127.0.0.1`, `--port=${port}`]
    const server = spawnCommand(program, args, {
      cwd: params.launch.cwd,
      env: { ...process.env, ...(params.launch.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const baseUrl = await waitForServerUrl(server, ctx.signal)
    const client = createOpencodeClient({ baseUrl })
    let sessionId = resume
    if (sessionId === undefined) {
      const created = await client.session.create({
        body: params.title === undefined ? {} : { title: params.title },
        query: { directory: params.launch.cwd },
      })
      const data = unwrap(created) as { id?: unknown }
      if (typeof data?.id !== 'string') throw new Error('OpenCode did not return a session id')
      sessionId = data.id
    }
    return new OpencodeSession(ctx, server, client, sessionId, params.launch.cwd)
  }

  async listCommands(): Promise<CommandInfo[]> {
    if (this.closed) return []
    const result = await this.client.command.list({ query: { directory: this.cwd } })
    const commands = unwrap(result) as Array<{ name?: unknown; description?: unknown }>
    if (!Array.isArray(commands)) return []
    return commands
      .filter((command) => typeof command.name === 'string' && command.name !== '')
      .map((command) => ({
        name: command.name as string,
        ...(typeof command.description === 'string' && command.description !== ''
          ? { description: command.description }
          : {}),
        kind: 'command' as const,
      }))
  }

  async send(input: PromptInput, turnId: string): Promise<void> {
    this.currentTurnId = turnId
    this.currentMessageId = null
    this.assistantText = ''
    this.turnCompleted = false
    this.abortController = new AbortController()
    const command = await this.leadingCommand(input)
    if (command !== null) {
      // OpenCode executes slash commands through its command endpoint; a prompt
      // containing `/name` would reach the model as plain text instead. The
      // endpoint answers when the turn ends, so acknowledge now and let its
      // events stream like a prompt; the response is a completion fallback.
      void this.client.session.command({
        path: { id: this.sessionId },
        query: { directory: this.cwd },
        body: { command: command.name, arguments: command.arguments },
      }).then(
        (result) => { this.finishCommand(result, turnId) },
        (cause: unknown) => {
          this.failTurn(turnId, cause instanceof Error ? cause.message : String(cause))
        },
      )
      return
    }
    const result = await this.client.session.promptAsync({
      path: { id: this.sessionId },
      query: { directory: this.cwd },
      body: {
        parts: [
          ...(input.text === '' ? [] : [{ type: 'text' as const, text: input.text }]),
          ...(input.attachments ?? []).map((path) => ({
            type: 'file' as const,
            mime: mimeFor(path),
            filename: path.split(/[\\/]/).pop() ?? path,
            url: pathToFileURL(path).href,
          })),
        ],
      },
    })
    this.reportTurnError(result, turnId)
  }

  /** A leading `/name args` the server knows as a command; attachments keep the prompt path. */
  private async leadingCommand(
    input: PromptInput,
  ): Promise<{ name: string; arguments: string } | null> {
    if ((input.attachments ?? []).length > 0) return null
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(input.text)
    if (match === null) return null
    const name = match[1] ?? ''
    if (this.commandNames === null) {
      try {
        this.commandNames = new Set((await this.listCommands()).map((command) => command.name))
      } catch {
        return null
      }
    }
    if (!this.commandNames.has(name)) return null
    return { name, arguments: (match[2] ?? '').trim() }
  }

  private reportTurnError(result: unknown, turnId: string): void {
    const error = (result as { error?: unknown }).error
    if (error !== undefined) this.failTurn(turnId, String(error))
  }

  /** A synchronous command response is the last resort when its events did not finish the turn. */
  private finishCommand(result: unknown, turnId: string): void {
    if ((result as { error?: unknown }).error !== undefined) {
      this.reportTurnError(result, turnId)
      return
    }
    if (this.currentTurnId !== turnId || this.turnCompleted) return
    const data = (result as { data?: unknown }).data
    if (isRecord(data)) {
      const info = isRecord(data['info']) ? data['info'] : null
      const messageId = info?.['id']
      if (this.currentMessageId === null && typeof messageId === 'string') {
        this.currentMessageId = messageId
      }
      if (this.assistantText === '' && Array.isArray(data['parts'])) {
        this.assistantText = data['parts']
          .flatMap((part) => (isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string'
            ? [part['text']]
            : []))
          .join('')
      }
    }
    this.completeTurn()
  }

  private failTurn(turnId: string, reason: string): void {
    if (this.closed || this.turnCompleted || this.currentTurnId !== turnId) return
    this.currentTurnId = null
    this.ctx.emit({ type: 'turn.failed', turnId, data: { reason } })
  }

  async cancel(turnId: string): Promise<void> {
    if (this.currentTurnId !== turnId) return
    this.finishReasoning()
    this.currentTurnId = null
    this.abortController?.abort()
    this.abortController = null
    this.ctx.emit({ type: 'turn.cancelled', turnId })
    await this.client.session.abort({
      path: { id: this.sessionId },
      query: { directory: this.cwd },
    }).catch(() => undefined)
  }

  async compact(): Promise<void> {
    await this.client.session.summarize({
      path: { id: this.sessionId },
      query: { directory: this.cwd },
    })
  }

  async close(): Promise<void> {
    this.closed = true
    this.abortController?.abort()
    this.server.kill('SIGTERM')
  }

  private async consumeEvents(): Promise<void> {
    try {
      const { stream } = await this.client.event.subscribe()
      for await (const event of stream) {
        this.handleEvent(event)
      }
    } catch (cause) {
      if (!this.closed) this.fail(cause instanceof Error ? cause.message : String(cause))
    }
  }

  private handleEvent(event: unknown): void {
    if (!isRecord(event) || typeof event['type'] !== 'string') return
    const type = event['type']
    const properties = isRecord(event['properties']) ? event['properties'] : {}
    if (type === 'message.part.updated') {
      const part = isRecord(properties['part']) ? properties['part'] : null
      if (part === null) return
      if (part['sessionID'] !== this.sessionId) return
      const delta = properties['delta']
      if (part['type'] === 'text' && typeof part['text'] === 'string') {
        this.assistantText = part['text']
        this.emit('message.delta', { text: typeof delta === 'string' ? delta : part['text'] })
      } else if (part['type'] === 'reasoning' && typeof part['text'] === 'string') {
        this.trackReasoning(part, typeof delta === 'string' ? delta : undefined)
      } else if (part['type'] === 'tool') {
        this.handleToolPart(part)
      }
      return
    }
    if (type === 'message.updated') {
      const info = isRecord(properties['info']) ? properties['info'] : null
      if (info === null || info['sessionID'] !== this.sessionId) return
      if (info['role'] === 'assistant' && typeof info['id'] === 'string') {
        this.currentMessageId = info['id']
      }
      return
    }
    if (type === 'permission.updated') {
      const permission = properties as Record<string, unknown>
      if (permission['sessionID'] !== this.sessionId) return
      void this.handlePermission(permission).catch((cause: unknown) => {
        if (this.closed) return
        this.emit('log', {
          stream: 'opencode',
          text: `permission failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        })
      })
      return
    }
    if (type === 'todo.updated') {
      if (properties['sessionID'] !== this.sessionId) return
      this.emit('plan.updated', { todos: properties['todos'] })
      return
    }
    if (type === 'session.idle') {
      if (properties['sessionID'] !== this.sessionId) return
      this.completeTurn()
      return
    }
    if (type === 'session.status') {
      if (properties['sessionID'] !== this.sessionId) return
      const status = isRecord(properties['status']) ? properties['status'] : null
      if (status?.['type'] === 'retry') {
        this.emit('log', { stream: 'status', text: status['message'] ?? 'Retrying' })
      }
      return
    }
    if (type === 'file.edited' && typeof properties['file'] === 'string') {
      this.emit('file.changed', { path: properties['file'] })
    }
  }

  private handleToolPart(part: Record<string, unknown>): void {
    const toolCallId = typeof part['callID'] === 'string'
      ? part['callID']
      : typeof part['id'] === 'string' ? part['id'] : null
    if (toolCallId === null) return
    const state = isRecord(part['state']) ? part['state'] : {}
    const status = state['status']
    if (status === 'pending' || status === 'running') {
      this.emit('tool.started', {
        toolCallId,
        name: part['tool'] ?? 'tool',
        input: state['input'] ?? null,
      })
    } else if (status === 'completed' || status === 'error') {
      this.emit('tool.completed', {
        toolCallId,
        isError: status === 'error',
        result: state['output'] ?? state['error'] ?? null,
        // Keep the input on the closing event too: a reattached/replayed tool
        // part can arrive already completed, and diff rows derive from it.
        ...(state['input'] === undefined ? {} : { input: state['input'] }),
      })
    }
  }

  private async handlePermission(permission: Record<string, unknown>): Promise<void> {
    const id = permission['id']
    if (typeof id !== 'string') return
    const decision = await this.ctx.requestPermission({
      requestId: `opencode_${id}`,
      ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
      title: typeof permission['title'] === 'string' ? permission['title'] : 'Allow this action?',
      ...(typeof permission['type'] === 'string' ? { description: permission['type'] } : {}),
      options: ['Allow once', 'Always allow', 'Deny'],
    })
    const response = decision.decision === 'always'
      ? 'always'
      : decision.decision === 'allow' ? 'once' : 'reject'
    await this.client.postSessionIdPermissionsPermissionId({
      path: { id: this.sessionId, permissionID: id },
      query: { directory: this.cwd },
      body: { response },
    }).catch(() => undefined)
  }

  /**
   * OpenCode streams cumulative reasoning parts. Emit only the new suffix, and
   * remember each part so the turn's end can journal the finished thought.
   */
  private trackReasoning(part: Record<string, unknown>, delta: string | undefined): void {
    const text = typeof part['text'] === 'string' ? part['text'] : ''
    if (text === '') return
    const id = typeof part['id'] === 'string' && part['id'] !== ''
      ? `reasoning:${part['id']}`
      : `reasoning:${this.currentMessageId ?? this.sessionId}:${String(this.reasoningParts.size + 1)}`
    const current = this.reasoningParts.get(id)
    this.reasoningParts.set(id, { text })
    const appended = current === undefined || !text.startsWith(current.text)
      ? text
      : text.slice(current.text.length)
    const emitted = delta !== undefined && delta !== '' ? delta : appended
    if (emitted !== '') this.emit('reasoning.delta', { text: emitted })
  }

  private finishReasoning(): void {
    for (const [reasoningId, part] of this.reasoningParts) {
      if (part.text.trim() !== '') {
        this.emit('reasoning.completed', { reasoningId, text: part.text })
      }
    }
    this.reasoningParts.clear()
  }

  private completeTurn(): void {
    if (this.currentTurnId === null || this.turnCompleted) return
    this.turnCompleted = true
    this.finishReasoning()
    const turnId = this.currentTurnId
    if (this.assistantText !== '') {
      this.ctx.emit({
        type: 'message.completed',
        turnId,
        data: {
          text: this.assistantText,
          ...(this.currentMessageId === null ? {} : { messageId: this.currentMessageId }),
        },
      })
    }
    this.currentTurnId = null
    this.assistantText = ''
    this.ctx.emit({
      type: 'turn.completed',
      turnId,
      data: { stopReason: 'end_turn', ...(this.currentMessageId === null ? {} : { messageId: this.currentMessageId }) },
    })
  }

  private fail(reason: string): void {
    if (this.closed) return
    this.closed = true
    const turnId = this.currentTurnId ?? undefined
    this.currentTurnId = null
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

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForServerUrl(child: ChildProcess, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
    const timer = setTimeout(() => reject(new Error('OpenCode server did not start')), 15_000)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('OpenCode server start cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    lines.on('line', (line) => {
      const match = /(https?:\/\/[^\s]+)/.exec(line)
      if (match === null) return
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(match[1] ?? '')
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new Error(`OpenCode server exited with code ${code ?? 'unknown'}`))
    })
  })
}

function unwrap(value: unknown): unknown {
  if (isRecord(value) && 'data' in value) return value['data']
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mimeFor(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'application/octet-stream'
}
