import { afterEach, describe, expect, it } from 'vitest'
import type { AgentAdapter, AgentSession, SessionContext } from '../../src/adapters/types'
import {
  PROTOCOL_VERSION,
  type Capabilities,
  type ModelOption,
} from '../../src/protocol/types'
import { FakeAdapter } from '../fake-adapter'
import { HostDriver } from '../host-driver'

const noCapabilities: Capabilities = {
  prompt: true,
  steer: false,
  cancel: true,
  permissions: false,
  questions: false,
  images: false,
  models: false,
  resume: false,
  usage: false,
  compaction: false,
  subagents: false,
  commands: false,
}

class BlockingAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'blocking'
  capabilities(): Capabilities {
    return { ...noCapabilities, steer: false }
  }
  async create(ctx: SessionContext): Promise<AgentSession> {
    return new BlockingSession(ctx)
  }
  async resume(ctx: SessionContext): Promise<AgentSession> {
    return new BlockingSession(ctx)
  }
  async listModels(): Promise<ModelOption[]> {
    return []
  }
}

class BlockingSession implements AgentSession {
  readonly providerHandle = 'blocking:1'
  private readonly ctx: SessionContext
  private turn: string | null = null
  constructor(ctx: SessionContext) { this.ctx = ctx }
  async send(_input: unknown, turnId: string): Promise<void> {
    this.turn = turnId
    await new Promise(() => {})
  }
  async cancel(turnId: string): Promise<void> {
    if (this.turn === turnId) this.ctx.emit({ type: 'turn.cancelled', turnId })
  }
  async close(): Promise<void> {}
}

class MinimalAdapter extends BlockingAdapter {
  async listModels(): Promise<{ id: string; label: string }[]> {
    return [{ id: 'fake', label: 'Fake' }]
  }
}

class HangingCreateAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'hanging'
  capabilities(): Capabilities { return noCapabilities }
  async create(): Promise<AgentSession> {
    await new Promise(() => {})
    throw new Error('unreachable')
  }
  async resume(): Promise<AgentSession> { throw new Error('unreachable') }
  async listModels(): Promise<ModelOption[]> { return [] }
}

class AuthSession implements AgentSession {
  readonly providerHandle = 'auth:1'
  private readonly ctx: SessionContext
  constructor(ctx: SessionContext) { this.ctx = ctx }
  async send(_input: unknown, turnId: string): Promise<void> {
    await this.ctx.requestAuth('Sign in to continue')
    this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason: 'end_turn' } })
  }
  async cancel(): Promise<void> {}
  async close(): Promise<void> {}
}

class AuthAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'auth'
  capabilities(): Capabilities { return noCapabilities }
  async create(ctx: SessionContext): Promise<AgentSession> { return new AuthSession(ctx) }
  async resume(ctx: SessionContext): Promise<AgentSession> { return new AuthSession(ctx) }
  async listModels(): Promise<ModelOption[]> { return [] }
}

class DuplicateTerminalSession implements AgentSession {
  readonly providerHandle = 'duplicate:1'
  private readonly ctx: SessionContext
  constructor(ctx: SessionContext) { this.ctx = ctx }
  async send(_input: unknown, turnId: string): Promise<void> {
    this.ctx.emit({ type: 'message.completed', turnId, data: { text: 'OK' } })
    this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason: 'end_turn' } })
    this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason: 'end_turn' } })
    this.ctx.emit({ type: 'turn.failed', turnId, data: { reason: 'late failure' } })
    this.ctx.emit({ type: 'message.delta', turnId, data: { text: 'late delta' } })
    this.ctx.emit({ type: 'usage.updated', data: { usage: { input: 1 } } })
  }
  async cancel(): Promise<void> {}
  async close(): Promise<void> {}
}

class DuplicateTerminalAdapter implements AgentAdapter {
  readonly harness = 'claude' as const
  readonly version = 'duplicate'
  capabilities(): Capabilities { return noCapabilities }
  async create(ctx: SessionContext): Promise<AgentSession> {
    return new DuplicateTerminalSession(ctx)
  }
  async resume(ctx: SessionContext): Promise<AgentSession> {
    return new DuplicateTerminalSession(ctx)
  }
  async listModels(): Promise<ModelOption[]> { return [] }
}

const drivers: HostDriver[] = []
function driver(adapter: AgentAdapter): HostDriver {
  const value = new HostDriver([adapter])
  drivers.push(value)
  return value
}
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((entry) => entry.close().catch(() => undefined)))
})

function createParams(sessionId: string, harness = 'claude') {
  return { sessionId, harness, launch: { cwd: process.cwd() } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('bridge protocol edge cases', () => {
  it('requires initialize first and rejects unsupported protocols', async () => {
    const host = driver(new FakeAdapter())
    await expect(host.call('ping', {})).rejects.toThrow('initialize must be the first request')
    await expect(host.call('initialize', { protocol: PROTOCOL_VERSION + 1 }))
      .rejects.toThrow('unsupported protocol')
  })

  it('validates session creation and duplicate sessions', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    await expect(host.call('session.create', {
      harness: 'claude',
      launch: { cwd: process.cwd() },
    })).rejects.toThrow('sessionId must be a non-empty string')
    await expect(host.call('session.create', createParams('bad', 'mystery')))
      .rejects.toThrow('unsupported harness')
    await host.create('dupe')
    await expect(host.create('dupe')).rejects.toThrow('session already exists')
  })

  it('validates prompts and enforces one active turn', async () => {
    const host = driver(new BlockingAdapter())
    await host.initialize()
    await host.create('edge')
    await expect(host.prompt('missing', 'hello')).rejects.toThrow('session not found')
    await expect(host.prompt('edge', '   ')).rejects.toThrow('prompt text is empty')
    await host.prompt('edge', 'hold')
    await expect(host.prompt('edge', 'second')).rejects.toThrow('already has an active turn')
    await expect(host.cancel('edge', 'missing')).rejects.toThrow('not active')
  })

  it('gates unsupported steer, compact, and models', async () => {
    const host = driver(new MinimalAdapter())
    await host.initialize()
    await host.create('minimal')
    await expect(host.call('turn.steer', {
      sessionId: 'minimal',
      turnId: 'turn_1',
      input: { text: 'hello' },
    })).rejects.toThrow('steering is not supported')
    await expect(host.call('session.compact', { sessionId: 'minimal' }))
      .rejects.toThrow('compaction is not supported')
    await expect(host.call('models.list', { harness: 'claude' }))
      .resolves.toEqual({ models: [{ id: 'fake', label: 'Fake' }] })
  })

  it('rejects duplicate turn IDs after completion', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'allow' }))
    await host.create('turns')
    await host.prompt('turns', 'hello', 'turn_fixed')
    await host.waitForEventType('turn.completed', 'turns')
    await expect(host.prompt('turns', 'again', 'turn_fixed'))
      .rejects.toThrow('turn already exists')
  })

  it('fails a turn when permission or question responses are invalid', async () => {
    const permissionHost = driver(new FakeAdapter())
    await permissionHost.initialize()
    permissionHost.setRequestHandler(async () => ({ decision: 'maybe' }))
    await permissionHost.create('bad_permission')
    await permissionHost.prompt('bad_permission', 'hello')
    await permissionHost.waitForEventType('turn.failed', 'bad_permission')

    const questionHost = driver(new FakeAdapter())
    await questionHost.initialize()
    questionHost.setRequestHandler(async (method) => {
      if (method === 'permission.request') return { decision: 'allow' }
      return { answers: [42] }
    })
    await questionHost.create('bad_question')
    await questionHost.prompt('bad_question', 'question please')
    await questionHost.waitForEventType('turn.failed', 'bad_question')
  })

  it('answers auth.required before completing the turn', async () => {
    const host = driver(new AuthAdapter())
    await host.initialize()
    let asked = false
    host.setRequestHandler(async (method) => {
      if (method === 'auth.required') asked = true
      return {}
    })
    await host.create('auth')
    await host.prompt('auth', 'hello')
    await host.waitForEventType('turn.completed', 'auth')
    expect(asked).toBe(true)
  })

  it('multiplexes sessions without sequence or event leakage', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'allow' }))
    await host.create('one')
    await host.create('two')
    await host.prompt('one', 'first')
    await host.prompt('two', 'second')
    await host.waitForEventType('turn.completed', 'one')
    await host.waitForEventType('turn.completed', 'two')
    for (const sessionId of ['one', 'two']) {
      const events = host.eventsFor(sessionId)
      expect(events[0]?.seq).toBe(1)
      expect(events.map((event) => event.seq)).toEqual(
        [...events.map((event) => event.seq)].sort((a, b) => a - b),
      )
      expect(events.every((event) => event.sessionId === sessionId)).toBe(true)
    }
  })

  it('cancels a pending question and closes a pending permission', async () => {
    const questionHost = driver(new FakeAdapter())
    await questionHost.initialize()
    let questionSeen: () => void = () => {}
    const questionStarted = new Promise<void>((resolve) => { questionSeen = resolve })
    questionHost.setRequestHandler(async (method) => {
      if (method === 'permission.request') return { decision: 'allow' }
      if (method === 'question.request') {
        questionSeen()
        return new Promise(() => {})
      }
      return {}
    })
    await questionHost.create('pending_question')
    await questionHost.prompt('pending_question', 'question please')
    await questionStarted
    await questionHost.cancel('pending_question', 'turn_1')
    await questionHost.waitForEventType('turn.cancelled', 'pending_question')

    const closeHost = driver(new FakeAdapter())
    await closeHost.initialize()
    let permissionSeen: () => void = () => {}
    const permissionStarted = new Promise<void>((resolve) => { permissionSeen = resolve })
    closeHost.setRequestHandler(async (method) => {
      if (method !== 'permission.request') return {}
      permissionSeen()
      return new Promise(() => {})
    })
    await closeHost.create('pending_close')
    await closeHost.prompt('pending_close', 'hold')
    await permissionStarted
    await closeHost.closeSession('pending_close')
    const status = await closeHost.waitForEvent(
      (event) => event.sessionId === 'pending_close'
        && event.type === 'session.status'
        && event.data?.['state'] === 'closed',
    )
    expect(status.data).toMatchObject({ state: 'closed' })
  })

  it('reports malformed JSON and oversized frames', async () => {
    const host = driver(new FakeAdapter())
    host.sendRaw('{not json')
    const malformed = await host.waitForRaw(
      (frame) => isRecord(frame) && frame['id'] === 'invalid',
    )
    expect(malformed).toMatchObject({
      error: { code: -32600 },
    })

    host.sendRaw(`{"jsonrpc":"2.0","id":"huge","method":"ping","params":"${'a'.repeat(8 * 1024 * 1024)}"}`)
    const oversized = await host.waitForRaw(
      (frame) => isRecord(frame) && frame['id'] === 'oversized',
    )
    expect(oversized).toMatchObject({
      error: { code: -32600 },
    })
  })

  it('rejects models.list for an unknown harness', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    await expect(host.call('models.list', { harness: 'mystery' }))
      .rejects.toThrow('unsupported harness')
  })

  it('rejects pending calls when the host closes during create', async () => {
    const host = driver(new HangingCreateAdapter())
    await host.initialize()
    const pending = host.call('session.create', createParams('hanging')).catch((error: unknown) => error)
    await host.close()
    expect(await pending).toBeInstanceOf(Error)
  })

  it('keeps terminal turn events idempotent', async () => {
    const host = driver(new DuplicateTerminalAdapter())
    await host.initialize()
    await host.create('terminal')
    await host.prompt('terminal', 'hello')
    await host.waitForEventType('turn.completed', 'terminal')

    const events = host.eventsFor('terminal')
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
    expect(events.filter((event) => event.type === 'turn.failed')).toHaveLength(0)
    expect(events.filter((event) => event.type === 'message.delta')).toHaveLength(0)
    expect(events.filter((event) => event.type === 'usage.updated')).toHaveLength(0)
  })

  it('handles repeated close and rejects prompts after close', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    await host.create('lifecycle')
    await host.closeSession('lifecycle')
    await expect(host.closeSession('lifecycle')).resolves.toEqual({ ok: true })
    await expect(host.closeSession('missing')).resolves.toEqual({ ok: true })
    await expect(host.prompt('lifecycle', 'hello')).rejects.toThrow('session not found')

    await host.create('resume-existing')
    await expect(host.call('session.resume', {
      ...createParams('resume-existing'),
      providerHandle: 'fake:resume-existing',
    })).rejects.toThrow('session already exists')
  })

  it('keeps Unicode line separators inside JSON strings intact', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'allow' }))
    await host.create('unicode')
    await host.prompt('unicode', 'line break')
    const completed = await host.waitForEventType('message.completed', 'unicode')
    expect(completed.data).toMatchObject({ text: 'Finished: line break' })
  })

  it('round-trips multi-megabyte prompts and events under the frame cap', async () => {
    const host = driver(new FakeAdapter())
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'allow' }))
    await host.create('large')
    const large = 'x'.repeat(2 * 1024 * 1024)
    await host.prompt('large', large)
    const completed = await host.waitForEvent(
      (event) => event.sessionId === 'large' && event.type === 'message.completed',
      10_000,
    )
    expect((completed.data?.['text'] as string).length).toBe(large.length + 'Finished: '.length)
  })
})
