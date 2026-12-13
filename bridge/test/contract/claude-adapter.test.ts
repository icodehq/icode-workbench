import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeAdapter } from '../../src/adapters/claude'
import { HostDriver } from '../host-driver'

const sdk = vi.hoisted(() => {
  class ScriptedQuery {
    private readonly queue: any[] = []
    private readonly waiters: Array<(result: IteratorResult<any>) => void> = []
    private ended = false
    readonly interrupt = vi.fn(async () => {})
    readonly setPermissionMode = vi.fn(async (mode: string) => ({
      mode: state.permissionModeAnswer ?? mode,
    }))
    readonly supportedCommands = vi.fn(async () => [
      {
        name: 'fixture-command',
        description: 'Fixture command',
        argumentHint: '<target>',
        aliases: ['fixture'],
        builtin: true,
      },
    ])
    readonly return = vi.fn(async () => {
      this.end()
    })

    push(message: any): void {
      const waiter = this.waiters.shift()
      if (waiter !== undefined) {
        waiter({ value: message, done: false })
        return
      }
      this.queue.push(message)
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
    query: null as ScriptedQuery | null,
    options: null as any,
    hold: false,
    permissionModeAnswer: null as string | null,
    messages: [] as any[],
  }

  function assistant(text: string, blocks: any[] = []): any {
    return {
      type: 'assistant',
      uuid: `assistant-${text}`,
      session_id: 'claude-fixture',
      message: { role: 'assistant', content: [{ type: 'text', text }, ...blocks] },
    }
  }

  function result(): any {
    return {
      type: 'result',
      subtype: 'success',
      uuid: 'result-1',
      session_id: 'claude-fixture',
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: 'done',
      stop_reason: 'end_turn',
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 2 },
    }
  }

  const query = vi.fn((args: { prompt: AsyncIterable<any>; options: any }) => {
    const scripted = new ScriptedQuery()
    state.query = scripted
    state.options = args.options
    scripted.push({
      type: 'system',
      subtype: 'init',
      session_id: 'claude-fixture',
      uuid: 'init-1',
      apiKeySource: 'none',
      cwd: process.cwd(),
      tools: [],
      mcp_servers: [],
      model: 'fixture-model',
      permissionMode: 'default',
      slash_commands: [],
      output_style: 'default',
    })
    void (async () => {
      for await (const message of args.prompt) {
        const content = message.message.content
        state.messages.push(content)
        const text = typeof content === 'string' ? content : ''
        if (state.hold) continue
        if (text.includes('think')) {
          scripted.push({
            type: 'stream_event',
            uuid: 'event-think-start',
            session_id: 'claude-fixture',
            event: {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'thinking', thinking: '' },
            },
          })
          scripted.push({
            type: 'stream_event',
            uuid: 'event-think-delta',
            session_id: 'claude-fixture',
            event: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'thinking_delta', thinking: 'pondering' },
            },
          })
          scripted.push({
            type: 'stream_event',
            uuid: 'event-think-stop',
            session_id: 'claude-fixture',
            event: { type: 'content_block_stop', index: 0 },
          })
          scripted.push(assistant('OK'))
          scripted.push(result())
          continue
        }
        if (text.includes('permission')) {
          const decision = await args.options.canUseTool(
            'Bash',
            { command: 'echo fixture' },
            { signal: new AbortController().signal, title: 'Allow Bash?' },
          )
          if (decision.behavior === 'deny') {
            scripted.push(assistant('denied'))
            scripted.push(result())
            continue
          }
          scripted.push({
            type: 'stream_event',
            uuid: 'event-1',
            session_id: 'claude-fixture',
            event: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: 'tool ' },
            },
          })
          scripted.push(assistant('tool ok', [
            { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'echo fixture' } },
          ]))
          scripted.push({
            type: 'user',
            uuid: 'tool-result-1',
            session_id: 'claude-fixture',
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'fixture', is_error: false }],
            },
          })
          scripted.push(result())
          continue
        }
        scripted.push({
          type: 'stream_event',
          uuid: 'event-2',
          session_id: 'claude-fixture',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'O' },
          },
        })
        scripted.push({
          type: 'stream_event',
          uuid: 'event-3',
          session_id: 'claude-fixture',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'K' },
          },
        })
        scripted.push(assistant('OK'))
        scripted.push(result())
      }
    })().catch(() => undefined)
    return scripted
  })

  return { state, query }
})

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: sdk.query }))

const drivers: HostDriver[] = []

async function createHost(): Promise<HostDriver> {
  sdk.state.hold = false
  const host = new HostDriver([new ClaudeAdapter()])
  drivers.push(host)
  await host.initialize()
  return host
}

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
})

describe('claude adapter contract', () => {
  it('maps init, streaming text, usage and result into protocol events', async () => {
    const host = await createHost()
    const created = await host.create('claude-basic') as { providerHandle?: string }
    expect(created.providerHandle).toBe('claude-fixture')

    await host.prompt('claude-basic', 'hello')
    const completed = await host.waitForEventType('message.completed', 'claude-basic')
    expect(completed.data).toMatchObject({ text: 'OK' })
    await host.waitForEventType('turn.completed', 'claude-basic')

    const types = host.eventsFor('claude-basic').map((event) => event.type)
    expect(types).toContain('session.status')
    expect(types.filter((type) => type === 'message.delta')).toHaveLength(2)
    expect(types).toContain('usage.updated')
    expect(types.indexOf('message.completed')).toBeLessThan(types.indexOf('turn.completed'))
  })

  it('journals a finished thinking block', async () => {
    const host = await createHost()
    await host.create('claude-think')
    await host.prompt('claude-think', 'think about it')
    const reasoning = await host.waitForEventType('reasoning.completed', 'claude-think')
    expect(reasoning.data).toMatchObject({ text: 'pondering' })
    await host.waitForEventType('turn.completed', 'claude-think')
    const types = host.eventsFor('claude-think').map((event) => event.type)
    expect(types.indexOf('reasoning.completed')).toBeLessThan(types.indexOf('turn.completed'))
  })

  it('maps the sdk permission callback to permission.request and tool events', async () => {
    const host = await createHost()
    const requests: Array<Record<string, unknown>> = []
    host.setRequestHandler(async (method, params) => {
      if (method === 'permission.request') {
        requests.push(params)
        return { decision: 'allow' }
      }
      return {}
    })
    await host.create('claude-permission')

    await host.prompt('claude-permission', 'permission please')
    const requested = await host.waitForEventType('permission.requested', 'claude-permission')
    expect(requested.data).toMatchObject({
      requestId: expect.stringContaining('claude_Bash_'),
      title: 'Allow Bash?',
      command: 'echo fixture',
    })
    await host.waitForEventType('tool.completed', 'claude-permission')
    await host.waitForEventType('turn.completed', 'claude-permission')

    expect(requests).toHaveLength(1)
    const events = host.eventsFor('claude-permission')
    expect(events.find((event) => event.type === 'permission.resolved')?.data)
      .toMatchObject({ decision: 'allow' })
    expect(events.find((event) => event.type === 'tool.started')?.data)
      .toMatchObject({ toolCallId: 'tool-1', name: 'Bash' })
    expect(events.find((event) => event.type === 'tool.completed')?.data)
      .toMatchObject({ toolCallId: 'tool-1', isError: false, result: 'fixture' })
  })

  it('reports a denied permission to the sdk', async () => {
    const host = await createHost()
    host.setRequestHandler(async () => ({ decision: 'deny' }))
    await host.create('claude-denied')

    await host.prompt('claude-denied', 'permission please')
    await host.waitForEventType('turn.completed', 'claude-denied')
    const resolved = host.eventsFor('claude-denied').find(
      (event) => event.type === 'permission.resolved',
    )
    expect(resolved?.data).toMatchObject({ decision: 'deny' })
    expect(host.eventsFor('claude-denied').some((event) => event.type === 'tool.started')).toBe(false)
  })

  it('sends image attachments as base64 content blocks', async () => {
    const host = await createHost()
    sdk.state.messages = []
    const file = join(process.cwd(), '..', 'fixture-shot.png')
    writeFileSync(file, Buffer.from('png-fixture'))
    try {
      await host.call('session.create', {
        sessionId: 'claude-images',
        harness: 'claude',
        launch: { cwd: process.cwd(), program: '/fixture/claude' },
      })
      await host.call('session.prompt', {
        sessionId: 'claude-images',
        turnId: 'turn_1',
        input: { text: 'look', attachments: [file] },
      })
      await host.waitForEventType('turn.completed', 'claude-images')
      expect(sdk.state.messages[0]).toEqual([
        { type: 'image', source: {
          type: 'base64', media_type: 'image/png',
          data: Buffer.from('png-fixture').toString('base64'),
        } },
        { type: 'text', text: 'look' },
      ])
    } finally {
      rmSync(file, { force: true })
    }
  })

  it('lists slash commands from the sdk session', async () => {
    const host = await createHost()
    await host.create('claude-commands')
    await expect(host.call('commands.list', {
      harness: 'claude',
      sessionId: 'claude-commands',
    })).resolves.toEqual({
      commands: [{
        name: 'fixture-command',
        description: 'Fixture command',
        kind: 'command',
        argumentHint: '<target>',
        aliases: ['fixture'],
        builtin: true,
      }],
    })
  })

  it('steers an active turn through the sdk streaming queue', async () => {
    const host = await createHost()
    await host.create('claude-steer')
    sdk.state.hold = true

    await host.prompt('claude-steer', 'hold')
    await expect(host.call('turn.steer', {
      sessionId: 'claude-steer',
      turnId: 'turn_1',
      input: { text: 'more context' },
    })).resolves.toEqual({ ok: true })
    await host.cancel('claude-steer', 'turn_1')
    await host.waitForEventType('turn.cancelled', 'claude-steer')
    sdk.state.hold = false
  })

  it('interrupts the sdk query when a turn is cancelled', async () => {
    const host = await createHost()
    await host.create('claude-cancel')
    sdk.state.hold = true

    await host.prompt('claude-cancel', 'wait')
    await host.cancel('claude-cancel', 'turn_1')
    await host.waitForEventType('turn.cancelled', 'claude-cancel')
    expect(sdk.state.query?.interrupt).toHaveBeenCalledTimes(1)
  })

  it('passes the resume handle and executable path to the sdk', async () => {
    const host = await createHost()
    await host.call('session.resume', {
      sessionId: 'claude-resume',
      harness: 'claude',
      providerHandle: 'resume-handle',
      launch: { cwd: process.cwd(), program: '/fixture/claude' },
    })
    expect(sdk.state.options).toMatchObject({
      resume: 'resume-handle',
      pathToClaudeCodeExecutable: '/fixture/claude',
      includePartialMessages: true,
    })
  })

  it('passes launch env, model and the initial permission mode', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'claude-mode-create',
      harness: 'claude',
      launch: {
        cwd: process.cwd(),
        program: '/fixture/claude',
        env: { FIXTURE_ENV: 'yes' },
      },
      model: 'fixture-model',
      permissionMode: 'full-access',
    })
    expect(sdk.state.options).toMatchObject({
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      model: 'fixture-model',
      env: expect.objectContaining({ FIXTURE_ENV: 'yes' }),
    })
  })

  it('switches the sdk permission mode and reports the effective mode', async () => {
    const host = await createHost()
    await host.create('claude-mode-switch')

    await expect(host.call('session.setPermissionMode', {
      sessionId: 'claude-mode-switch',
      mode: 'auto',
    })).resolves.toEqual({ mode: 'auto', applied: true })
    expect(sdk.state.query?.setPermissionMode).toHaveBeenCalledWith('auto')

    sdk.state.permissionModeAnswer = 'auto'
    await expect(host.call('session.setPermissionMode', {
      sessionId: 'claude-mode-switch',
      mode: 'full-access',
    })).resolves.toEqual({ mode: 'auto', applied: false })
    sdk.state.permissionModeAnswer = null
  })
})
