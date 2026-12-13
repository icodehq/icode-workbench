import type {
  AgentAdapter,
  AgentSession,
  SessionContext,
} from '../src/adapters/types'
import type {
  Capabilities,
  ModelOption,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../src/protocol/types'

const capabilities: Capabilities = {
  prompt: true,
  steer: true,
  cancel: true,
  permissions: true,
  questions: true,
  images: true,
  models: true,
  resume: true,
  usage: true,
  compaction: true,
  subagents: true,
  commands: true,
}

export class FakeAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'fake-1'
  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext): Promise<AgentSession> {
    return new FakeSession(ctx)
  }

  async resume(ctx: SessionContext): Promise<AgentSession> {
    return new FakeSession(ctx)
  }

  async listModels(): Promise<ModelOption[]> {
    return [
      { id: 'fake-model', label: 'Fake model', efforts: ['low', 'high'], defaultEffort: 'high' },
    ]
  }
}

class FakeSession implements AgentSession {
  readonly providerHandle: string
  private readonly ctx: SessionContext
  private readonly turns = new Map<string, AbortController>()
  private closed = false

  constructor(ctx: SessionContext) {
    this.ctx = ctx
    this.providerHandle = `fake:${ctx.sessionId}`
  }

  async send(input: PromptInput, turnId: string): Promise<void> {
    const controller = new AbortController()
    this.turns.set(turnId, controller)
    try {
      await this.sleep(5, controller.signal)
      if (controller.signal.aborted) return
      this.emit('message.delta', turnId, { text: `Echo: ${input.text}` })
      this.emit('tool.started', turnId, {
        toolCallId: `tool_${turnId}`,
        name: 'read',
        input: { path: 'src/example.ts' },
      })

      const permission = await this.ctx.requestPermission({
        requestId: `perm_${turnId}`,
        turnId,
        title: 'Run the example tool?',
        description: 'The fake adapter asks before using its tool.',
        command: 'example --check',
      })
      if (permission.decision === 'deny') {
        this.emit('turn.failed', turnId, { reason: 'permission denied' })
        return
      }

      if (input.text.toLowerCase().includes('question')) {
        await this.ctx.requestQuestion({
          requestId: `question_${turnId}`,
          turnId,
          question: 'Which path should I use?',
          options: [
            { label: 'src/example.ts', description: 'The existing file' },
            { label: 'src/other.ts', description: 'A new file' },
          ],
        })
      }

      await this.sleep(5, controller.signal)
      if (controller.signal.aborted) return
      this.emit('tool.completed', turnId, {
        toolCallId: `tool_${turnId}`,
        result: 'ok',
      })
      this.emit('usage.updated', turnId, { inputTokens: 12, outputTokens: 4 })
      this.emit('message.completed', turnId, { text: `Finished: ${input.text}` })
      this.emit('turn.completed', turnId, { stopReason: 'end_turn' })
    } finally {
      this.turns.delete(turnId)
    }
  }

  async steer(_turnId: string, _input: PromptInput): Promise<void> {
    // The fake adapter accepts steering but does not change its script.
  }

  async cancel(turnId: string): Promise<void> {
    const controller = this.turns.get(turnId)
    controller?.abort()
    this.emit('turn.cancelled', turnId, { reason: 'cancelled' })
  }

  async compact(): Promise<void> {
    // No-op.
  }

  async close(): Promise<void> {
    this.closed = true
    for (const controller of this.turns.values()) controller.abort()
    this.turns.clear()
  }

  private emit(
    type: Parameters<SessionContext['emit']>[0]['type'],
    turnId: string,
    data: Record<string, unknown>,
  ): void {
    if (this.closed) return
    this.ctx.emit({ type, turnId, data })
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, ms)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
  }
}
