import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpencodeAdapter } from '../../src/adapters/opencode'
import { HostDriver } from '../host-driver'

const sdk = vi.hoisted(() => {
  class FakeStream {
    private readonly queue: any[] = []
    private readonly waiters: Array<(result: IteratorResult<any>) => void> = []
    private ended = false

    push(event: any): void {
      const waiter = this.waiters.shift()
      if (waiter !== undefined) {
        waiter({ value: event, done: false })
        return
      }
      this.queue.push(event)
    }

    end(): void {
      this.ended = true
      for (const waiter of this.waiters.splice(0)) {
        waiter({ value: undefined, done: true })
      }
    }

    [Symbol.asyncIterator](): AsyncIterator<any> {
      return {
        next: () => {
          const value = this.queue.shift()
          if (value !== undefined) return Promise.resolve({ value, done: false })
          if (this.ended) return Promise.resolve({ value: undefined, done: true })
          return new Promise((resolve) => this.waiters.push(resolve))
        },
      }
    }
  }

  const state = {
    clientOptions: null as any,
    stream: null as FakeStream | null,
    created: 0,
    promptCalls: [] as any[],
    commandCalls: [] as any[],
    commandResponse: {} as any,
    permissionResponse: null as any,
    abort: vi.fn(async () => ({})),
    summarize: vi.fn(async () => ({})),
    permissionPost: vi.fn(async (args: any) => {
      state.permissionResponse = args
      return {}
    }),
  }

  const createOpencodeClient = vi.fn((options: any) => {
    state.clientOptions = options
    state.stream = new FakeStream()
    return {
      session: {
        create: async () => {
          state.created += 1
          return { data: { id: 'oc-session-fixture' } }
        },
        promptAsync: async (args: any) => {
          state.promptCalls.push(args)
          return {}
        },
        command: async (args: any) => {
          state.commandCalls.push(args)
          return state.commandResponse
        },
        abort: state.abort,
        summarize: state.summarize,
      },
      command: {
        list: async () => ({ data: [{ name: 'fixture-command', description: 'Fixture command', template: '' }] }),
      },
      event: {
        subscribe: async () => ({ stream: state.stream }),
      },
      postSessionIdPermissionsPermissionId: state.permissionPost,
    }
  })

  return { state, createOpencodeClient }
})

vi.mock('@opencode-ai/sdk', () => ({ createOpencodeClient: sdk.createOpencodeClient }))

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'opencode-serve-child.mjs',
)

const drivers: HostDriver[] = []

function launch(env?: Record<string, string>) {
  return {
    cwd: process.cwd(),
    program: process.execPath,
    args: [fixture],
    ...(env === undefined ? {} : { env }),
  }
}

async function createHost(): Promise<HostDriver> {
  sdk.state.created = 0
  sdk.state.promptCalls = []
  sdk.state.commandCalls = []
  sdk.state.commandResponse = {}
  sdk.state.permissionResponse = null
  sdk.state.abort.mockClear()
  sdk.state.summarize.mockClear()
  sdk.state.permissionPost.mockClear()
  const host = new HostDriver([new OpencodeAdapter()])
  drivers.push(host)
  await host.initialize()
  return host
}

function push(event: { type: string; properties?: Record<string, unknown> }): void {
  sdk.state.stream?.push(event)
}

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
})

describe('opencode adapter contract', () => {
  it('forwards image attachments as file parts', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'oc-images',
      harness: 'opencode',
      launch: launch(),
    })
    await host.call('session.prompt', {
      sessionId: 'oc-images',
      input: { text: 'look', attachments: ['/fixture/shot.png'] },
    })
    expect(sdk.state.promptCalls[0].body.parts).toEqual([
      { type: 'text', text: 'look' },
      { type: 'file', mime: 'image/png', filename: 'shot.png', url: 'file:///fixture/shot.png' },
    ])
  })

  it('lists commands from the OpenCode server', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'oc-commands',
      harness: 'opencode',
      launch: launch(),
    })
    await expect(host.call('commands.list', {
      harness: 'opencode',
      sessionId: 'oc-commands',
    })).resolves.toEqual({
      commands: [{ name: 'fixture-command', description: 'Fixture command', kind: 'command' }],
    })
  })

  it('executes a leading known command through the command endpoint', async () => {
    const host = await createHost()
    await host.call('session.create', { sessionId: 'oc-command', harness: 'opencode', launch: launch() })
    await host.prompt('oc-command', '/fixture-command deploy now')
    await expect.poll(() => sdk.state.commandCalls.length).toBe(1)
    expect(sdk.state.commandCalls[0]).toMatchObject({
      path: { id: 'oc-session-fixture' },
      query: { directory: process.cwd() },
      body: { command: 'fixture-command', arguments: 'deploy now' },
    })
    expect(sdk.state.promptCalls).toHaveLength(0)
    // The response alone finishes the turn when the event stream stays quiet.
    await host.waitForEventType('turn.completed', 'oc-command')
  })

  it('completes a command from its response parts when no events arrive', async () => {
    const host = await createHost()
    sdk.state.commandResponse = {
      data: {
        info: { id: 'message-cmd' },
        parts: [{ type: 'text', text: 'Command finished' }],
      },
    }
    await host.call('session.create', { sessionId: 'oc-command-text', harness: 'opencode', launch: launch() })
    await host.prompt('oc-command-text', '/fixture-command now')
    const message = await host.waitForEventType('message.completed', 'oc-command-text')
    expect(message.data).toMatchObject({ text: 'Command finished', messageId: 'message-cmd' })
    await host.waitForEventType('turn.completed', 'oc-command-text')
  })

  it('keeps an unknown leading slash as prompt text', async () => {
    const host = await createHost()
    await host.call('session.create', { sessionId: 'oc-unknown', harness: 'opencode', launch: launch() })
    await host.prompt('oc-unknown', '/fixture-unknown hello')
    await expect.poll(() => sdk.state.promptCalls.length).toBe(1)
    expect(sdk.state.commandCalls).toHaveLength(0)
    expect(sdk.state.promptCalls[0]).toMatchObject({
      body: { parts: [{ type: 'text', text: '/fixture-unknown hello' }] },
    })
  })

  it('journals reasoning parts when the turn goes idle', async () => {
    const host = await createHost()
    await host.call('session.create', { sessionId: 'oc-reasoning', harness: 'opencode', launch: launch() })
    await host.prompt('oc-reasoning', 'think')
    push({ type: 'message.part.updated', properties: {
      part: { sessionID: 'oc-session-fixture', id: 'reason-1', type: 'reasoning', text: 'step one' },
    } })
    push({ type: 'message.part.updated', properties: {
      delta: ' two',
      part: { sessionID: 'oc-session-fixture', id: 'reason-1', type: 'reasoning', text: 'step one two' },
    } })
    push({ type: 'session.idle', properties: { sessionID: 'oc-session-fixture' } })
    const reasoning = await host.waitForEventType('reasoning.completed', 'oc-reasoning')
    expect(reasoning.data).toEqual({ reasoningId: 'reasoning:reason-1', text: 'step one two' })
    await host.waitForEventType('turn.completed', 'oc-reasoning')
    const deltas = host.eventsFor('oc-reasoning')
      .filter((event) => event.type === 'reasoning.delta')
      .map((event) => event.data?.text)
    expect(deltas).toEqual(['step one', ' two'])
  })

  it('creates a server session and maps text parts into a completed message', async () => {
    const host = await createHost()
    const created = await host.call('session.create', {
      sessionId: 'oc-basic',
      harness: 'opencode',
      launch: launch(),
      title: 'Fixture title',
    }) as { providerHandle?: string }
    expect(created.providerHandle).toBe('oc-session-fixture')
    expect(sdk.state.created).toBe(1)
    expect(sdk.state.clientOptions).toMatchObject({ baseUrl: 'http://127.0.0.1:9' })

    await host.prompt('oc-basic', 'hello')
    await expect.poll(() => sdk.state.promptCalls.length).toBe(1)
    expect(sdk.state.promptCalls[0]).toMatchObject({
      path: { id: 'oc-session-fixture' },
      query: { directory: process.cwd() },
      body: { parts: [{ type: 'text', text: 'hello' }] },
    })

    push({ type: 'message.updated', properties: {
      info: { sessionID: 'oc-session-fixture', role: 'assistant', id: 'message-1' },
    } })
    push({ type: 'message.part.updated', properties: {
      delta: 'O',
      part: { sessionID: 'oc-session-fixture', type: 'text', text: 'O' },
    } })
    push({ type: 'message.part.updated', properties: {
      delta: 'K',
      part: { sessionID: 'oc-session-fixture', type: 'text', text: 'OK' },
    } })
    push({ type: 'session.idle', properties: { sessionID: 'oc-session-fixture' } })

    const completed = await host.waitForEventType('message.completed', 'oc-basic')
    expect(completed.data).toMatchObject({ text: 'OK', messageId: 'message-1' })
    await host.waitForEventType('turn.completed', 'oc-basic')
    const types = host.eventsFor('oc-basic').map((event) => event.type)
    expect(types.filter((type) => type === 'message.delta')).toHaveLength(2)
  })

  it('maps tool, reasoning, todo and file events', async () => {
    const host = await createHost()
    await host.call('session.create', { sessionId: 'oc-items', harness: 'opencode', launch: launch() })
    await host.prompt('oc-items', 'run items')

    push({ type: 'message.part.updated', properties: {
      part: {
        sessionID: 'oc-session-fixture',
        type: 'tool',
        callID: 'tool-1',
        tool: 'bash',
        state: { status: 'running', input: { command: 'ls' } },
      },
    } })
    push({ type: 'message.part.updated', properties: {
      part: {
        sessionID: 'oc-session-fixture',
        type: 'tool',
        callID: 'tool-1',
        tool: 'bash',
        state: { status: 'completed', output: 'files' },
      },
    } })
    push({ type: 'message.part.updated', properties: {
      delta: 'think',
      part: { sessionID: 'oc-session-fixture', type: 'reasoning', text: 'think' },
    } })
    push({ type: 'todo.updated', properties: {
      sessionID: 'oc-session-fixture',
      todos: [{ content: 'step', status: 'pending' }],
    } })
    push({ type: 'file.edited', properties: { file: 'src/a.ts' } })
    push({ type: 'session.status', properties: {
      sessionID: 'oc-session-fixture',
      status: { type: 'retry', message: 'retrying' },
    } })
    push({ type: 'session.idle', properties: { sessionID: 'oc-session-fixture' } })
    await host.waitForEventType('turn.completed', 'oc-items')

    const events = host.eventsFor('oc-items')
    expect(events.find((event) => event.type === 'tool.started')?.data)
      .toMatchObject({ toolCallId: 'tool-1', name: 'bash', input: { command: 'ls' } })
    expect(events.find((event) => event.type === 'tool.completed')?.data)
      .toMatchObject({ toolCallId: 'tool-1', isError: false, result: 'files' })
    expect(events.some((event) => event.type === 'reasoning.delta')).toBe(true)
    expect(events.find((event) => event.type === 'plan.updated')?.data)
      .toMatchObject({ todos: [{ content: 'step', status: 'pending' }] })
    expect(events.find((event) => event.type === 'file.changed')?.data)
      .toMatchObject({ path: 'src/a.ts' })
    expect(events.find((event) => event.type === 'log')?.data)
      .toMatchObject({ text: 'retrying' })
  })

  it('answers a permission request through the protocol', async () => {
    const host = await createHost()
    host.setRequestHandler(async (method) => {
      if (method === 'permission.request') return { decision: 'always' }
      return {}
    })
    await host.call('session.create', { sessionId: 'oc-permission', harness: 'opencode', launch: launch() })
    await host.prompt('oc-permission', 'permission please')

    push({ type: 'permission.updated', properties: {
      id: 'perm-1',
      sessionID: 'oc-session-fixture',
      title: 'Allow the fixture command?',
      type: 'bash',
    } })
    const requested = await host.waitForEventType('permission.requested', 'oc-permission')
    expect(requested.data).toMatchObject({
      requestId: 'opencode_perm-1',
      title: 'Allow the fixture command?',
      description: 'bash',
    })
    await host.waitForEventType('permission.resolved', 'oc-permission')
    await expect.poll(() => sdk.state.permissionResponse).not.toBeNull()
    expect(sdk.state.permissionResponse).toMatchObject({
      path: { id: 'oc-session-fixture', permissionID: 'perm-1' },
      body: { response: 'always' },
    })

    push({ type: 'session.idle', properties: { sessionID: 'oc-session-fixture' } })
    await host.waitForEventType('turn.completed', 'oc-permission')
  })

  it('resumes without creating a session and forwards compact', async () => {
    const host = await createHost()
    const created = await host.call('session.resume', {
      sessionId: 'oc-resume',
      harness: 'opencode',
      providerHandle: 'oc-existing',
      launch: launch(),
    }) as { providerHandle?: string }
    expect(created.providerHandle).toBe('oc-existing')
    expect(sdk.state.created).toBe(0)

    await host.call('session.compact', { sessionId: 'oc-resume' })
    expect(sdk.state.summarize).toHaveBeenCalledWith({
      path: { id: 'oc-existing' },
      query: { directory: process.cwd() },
    })
  })

  it('aborts the provider session when a turn is cancelled', async () => {
    const host = await createHost()
    await host.call('session.create', { sessionId: 'oc-cancel', harness: 'opencode', launch: launch() })
    const turn = await host.prompt('oc-cancel', 'wait') as { turnId: string }
    await host.cancel('oc-cancel', turn.turnId)
    await host.waitForEventType('turn.cancelled', 'oc-cancel')
    await expect.poll(() => sdk.state.abort.mock.calls.length).toBe(1)
    expect(sdk.state.abort).toHaveBeenCalledWith({
      path: { id: 'oc-session-fixture' },
      query: { directory: process.cwd() },
    })
  })

  it('cancels a turn while a permission is pending', async () => {
    const host = await createHost()
    host.setRequestHandler(async (method) => {
      if (method === 'permission.request') return new Promise(() => {})
      return {}
    })
    await host.call('session.create', { sessionId: 'oc-permission-cancel', harness: 'opencode', launch: launch() })
    const turn = await host.prompt('oc-permission-cancel', 'wait') as { turnId: string }
    push({ type: 'permission.updated', properties: {
      id: 'perm-2',
      sessionID: 'oc-session-fixture',
      title: 'Wait for cancellation?',
      type: 'bash',
    } })
    await host.waitForEventType('permission.requested', 'oc-permission-cancel')
    await host.cancel('oc-permission-cancel', turn.turnId)
    await host.waitForEventType('turn.cancelled', 'oc-permission-cancel')
    const log = await host.waitForEvent(
      (event) => event.sessionId === 'oc-permission-cancel'
        && event.type === 'log'
        && String(event.data?.['text']).startsWith('permission failed:'),
    )
    expect(log.data?.['text']).toContain('permission failed:')
  })

  it('fails when the server exits', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'oc-exit',
      harness: 'opencode',
      launch: launch({ OPENCODE_FIXTURE_EXIT_MS: '100' }),
    })
    const failed = await host.waitForEventType('turn.failed', 'oc-exit', 5_000)
    expect(failed.data).toMatchObject({ reason: 'OpenCode server exited with code 7' })
  })
})
