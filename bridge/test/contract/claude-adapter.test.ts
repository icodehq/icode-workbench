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
    readonly stopTask = vi.fn(async (_taskId: string) => {})
    readonly backgroundTasks = vi.fn(async () => true)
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
        if (text.includes('edit')) {
          scripted.push(assistant('Editing', [
            {
              type: 'tool_use',
              id: 'tool-edit',
              name: 'Edit',
              input: {
                file_path: 'src/a.ts',
                old_string: 'old line',
                new_string: 'new line',
              },
            },
          ]))
          scripted.push({
            type: 'user',
            uuid: 'edit-result',
            session_id: 'claude-fixture',
            tool_use_result: {
              filePath: 'src/a.ts',
              oldString: 'old line',
              newString: 'new line',
              originalFile: 'old line\n',
              structuredPatch: [{
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 1,
                lines: ['-old line', '+new line'],
              }],
              userModified: false,
              replaceAll: false,
            },
            message: {
              role: 'user',
              content: [{
                type: 'tool_result',
                tool_use_id: 'tool-edit',
                content: 'The file src/a.ts has been updated.',
                is_error: false,
              }],
            },
          })
          scripted.push(result())
          continue
        }
        if (text.includes('subagent')) {
          scripted.push(assistant('Delegating', [
            { type: 'tool_use', id: 'task-tool', name: 'Task', input: {
              description: 'Inspect code', subagent_type: 'Explore', prompt: 'look around',
            } },
          ]))
          scripted.push({
            type: 'stream_event', uuid: 'child-stream', session_id: 'claude-fixture',
            parent_tool_use_id: 'task-tool',
            event: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: 'child ' },
            },
          })
          scripted.push({
            type: 'assistant', uuid: 'child-1', session_id: 'claude-fixture',
            parent_tool_use_id: 'task-tool',
            message: {
              role: 'assistant', model: 'claude-haiku',
              content: [
                { type: 'text', text: 'child working' },
                { type: 'tool_use', id: 'child-tool-1', name: 'Read', input: { file_path: 'README.md' } },
              ],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          })
          scripted.push({
            type: 'user', uuid: 'child-res', session_id: 'claude-fixture',
            parent_tool_use_id: 'task-tool',
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: 'child-tool-1', content: 'file contents', is_error: false }],
            },
          })
          scripted.push({
            type: 'system', subtype: 'task_started', uuid: 'task-start',
            session_id: 'claude-fixture', task_id: 'task-agent', tool_use_id: 'task-tool',
            task_type: 'local_agent', subagent_type: 'Explore', description: 'Inspect code',
            prompt: 'look around', is_backgrounded: true,
          })
          scripted.push({
            type: 'system', subtype: 'task_progress', uuid: 'task-progress',
            session_id: 'claude-fixture', task_id: 'task-agent', tool_use_id: 'task-tool',
            description: 'Inspect code', usage: { total_tokens: 42, tool_uses: 1, duration_ms: 800 },
            summary: 'reading files',
          })
          scripted.push({
            type: 'system', subtype: 'task_notification', uuid: 'task-notify',
            session_id: 'claude-fixture', task_id: 'task-agent', tool_use_id: 'task-tool',
            status: 'completed', summary: 'Found 2 files',
            output_file: '/tmp/agent.log',
            usage: { total_tokens: 77, tool_uses: 2, duration_ms: 1200 },
          })
          scripted.push(assistant('Done'))
          scripted.push(result())
          continue
        }
        if (text.includes('wake')) {
          scripted.push({
            type: 'system', subtype: 'task_started', uuid: 'wake-start', session_id: 'claude-fixture',
            task_id: 'task-wake', tool_use_id: 'tool-wake', task_type: 'local_bash',
            description: 'Build', is_backgrounded: true,
          })
          scripted.push(assistant('started', [
            { type: 'tool_use', id: 'tool-wake', name: 'Bash', input: { command: 'npm run build' } },
          ]))
          scripted.push({
            type: 'user', uuid: 'wake-result', session_id: 'claude-fixture',
            message: { role: 'user', content: [{
              type: 'tool_result', tool_use_id: 'tool-wake', content: 'running in background',
              is_error: false,
            }] },
          })
          scripted.push(result())
          // The notification arrives after the main turn ended and wakes the model.
          scripted.push({
            type: 'system', subtype: 'task_notification', uuid: 'wake-notify', session_id: 'claude-fixture',
            task_id: 'task-wake', tool_use_id: 'tool-wake', status: 'completed', summary: 'build done',
          })
          scripted.push({
            type: 'assistant', uuid: 'wake-assistant', session_id: 'claude-fixture',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Build finished' }] },
          })
          scripted.push(result())
          continue
        }
        if (text.includes('roster')) {
          scripted.push({
            type: 'system', subtype: 'background_tasks_changed', uuid: 'roster-start',
            session_id: 'claude-fixture',
            tasks: [
              {
                task_id: 'task-one', task_type: 'local_bash', description: 'Serve',
                status: 'running', is_backgrounded: true,
              },
              {
                task_id: 'task-ambient', task_type: 'local_bash', description: 'Ambient',
                status: 'running', is_backgrounded: true, ambient: true,
              },
            ],
          })
          scripted.push(assistant('ok'))
          scripted.push(result())
          continue
        }
        if (text.includes('compact-fail')) {
          scripted.push({
            type: 'system', subtype: 'status', status: 'compacting',
            uuid: 'compact-fail-start', session_id: 'claude-fixture',
          })
          scripted.push({
            type: 'system', subtype: 'status', status: null,
            compact_result: 'failed', compact_error: 'context window unavailable',
            uuid: 'compact-fail-end', session_id: 'claude-fixture',
          })
          scripted.push(result())
          continue
        }
        if (text.includes('compact-status-only')) {
          scripted.push({
            type: 'system', subtype: 'status', status: 'compacting',
            uuid: 'compact-status-start', session_id: 'claude-fixture',
          })
          scripted.push({
            type: 'system', subtype: 'status', status: null, compact_result: 'success',
            uuid: 'compact-status-end', session_id: 'claude-fixture',
          })
          scripted.push(result())
          continue
        }
        if (text.includes('compact')) {
          scripted.push({
            type: 'system', subtype: 'status', status: 'compacting',
            uuid: 'compact-start', session_id: 'claude-fixture',
          })
          scripted.push({
            type: 'system', subtype: 'status', status: null, compact_result: 'success',
            uuid: 'compact-end', session_id: 'claude-fixture',
          })
          scripted.push({
            type: 'system', subtype: 'compact_boundary', uuid: 'compact-boundary',
            session_id: 'claude-fixture',
            compact_metadata: { trigger: 'manual', pre_tokens: 180000, post_tokens: 24000, duration_ms: 4200 },
          })
          scripted.push(result())
          continue
        }
        if (text.includes('background')) {
          scripted.push({
            type: 'system', subtype: 'task_started', uuid: 'bg-start', session_id: 'claude-fixture',
            task_id: 'task-bg', tool_use_id: 'tool-bash', task_type: 'local_bash',
            description: 'Run server', is_backgrounded: true,
          })
          scripted.push(assistant('started', [
            { type: 'tool_use', id: 'tool-bash', name: 'Bash', input: { command: 'node server.js' } },
          ]))
          scripted.push({
            type: 'user', uuid: 'bg-result', session_id: 'claude-fixture',
            message: { role: 'user', content: [{
              type: 'tool_result', tool_use_id: 'tool-bash', content: 'running in background',
              is_error: false,
            }] },
          })
          scripted.push({
            type: 'system', subtype: 'task_progress', uuid: 'bg-progress',
            session_id: 'claude-fixture', task_id: 'task-bg',
            usage: { total_tokens: 120, tool_uses: 1, duration_ms: 500 },
            summary: 'listening',
          })
          scripted.push(result())
          scripted.push({
            type: 'system', subtype: 'task_notification', uuid: 'bg-notify',
            session_id: 'claude-fixture', task_id: 'task-bg',
            status: 'completed', summary: 'server done', output_file: '/tmp/server.log',
            usage: { total_tokens: 150, tool_uses: 2, duration_ms: 1000 },
          })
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

  it('reports context compaction status and metadata around a /compact turn', async () => {
    const host = await createHost()
    await host.create('claude-compact')
    await host.prompt('claude-compact', '/compact')
    await host.waitForEventType('turn.completed', 'claude-compact')

    const events = host.eventsFor('claude-compact')
    expect(events.filter((event) => event.type === 'context.compacting').map((event) => event.data))
      .toEqual([{ active: true }, { active: false }])
    const compacted = events.find((event) => event.type === 'context.compacted')
    expect(compacted?.turnId).toBeTruthy()
    expect(compacted?.data).toEqual({
      trigger: 'manual', preTokens: 180000, postTokens: 24000, durationMs: 4200,
    })
    expect(events.findIndex((event) => event.type === 'context.compacted'))
      .toBeLessThan(events.findIndex((event) => event.type === 'turn.completed'))
  })

  it('reports a failed context compaction', async () => {
    const host = await createHost()
    await host.create('claude-compact-fail')
    await host.prompt('claude-compact-fail', 'compact-fail')
    await host.waitForEventType('turn.completed', 'claude-compact-fail')

    const events = host.eventsFor('claude-compact-fail')
    expect(events.filter((event) => event.type === 'context.compacting').map((event) => event.data))
      .toEqual([{ active: true }, { active: false }])
    expect(events.find((event) => event.type === 'context.compact_failed')?.data)
      .toEqual({ error: 'context window unavailable' })
    expect(events.some((event) => event.type === 'context.compacted')).toBe(false)
  })

  it('settles a compact status success that has no compact boundary frame', async () => {
    const host = await createHost()
    await host.create('claude-compact-status')
    await host.prompt('claude-compact-status', 'compact-status-only')
    await host.waitForEventType('turn.completed', 'claude-compact-status')

    const events = host.eventsFor('claude-compact-status')
    const compacted = events.find((event) => event.type === 'context.compacted')
    expect(compacted?.data).toEqual({})
    expect(events.findIndex((event) => event.type === 'context.compacted'))
      .toBeLessThan(events.findIndex((event) => event.type === 'turn.completed'))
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

  it('emits a file.changed diff from a structured edit tool result', async () => {
    const host = await createHost()
    await host.create('claude-edit')
    await host.prompt('claude-edit', 'edit please')
    await host.waitForEventType('file.changed', 'claude-edit')
    await host.waitForEventType('turn.completed', 'claude-edit')

    const events = host.eventsFor('claude-edit')
    expect(events.find((event) => event.type === 'file.changed')?.data).toEqual({
      toolCallId: 'tool-edit',
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: '@@ -1 +1 @@\n-old line\n+new line',
      additions: 1,
      deletions: 1,
    })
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

  it('appends Bot instructions to the claude_code system prompt', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'claude-instructions',
      harness: 'claude',
      launch: { cwd: process.cwd() },
      instructions: 'Always answer in haiku.',
    })
    expect(sdk.state.options.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'Always answer in haiku.',
      snapshot: true,
    })

    const plain = await createHost()
    await plain.call('session.create', {
      sessionId: 'claude-plain',
      harness: 'claude',
      launch: { cwd: process.cwd() },
      instructions: '   ',
    })
    expect(sdk.state.options.systemPrompt).toBeUndefined()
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

  it('enables subagent forwarding and background task controls', async () => {
    const host = await createHost()
    await host.create('claude-work-options')
    expect(sdk.state.options).toMatchObject({
      forwardSubagentText: true,
      perTaskStopAffordance: true,
    })
  })

  it('publishes background tasks across turn completion and stops tasks through the sdk', async () => {
    const host = await createHost()
    await host.create('claude-bg')
    await host.prompt('claude-bg', 'run background work')
    const done = await host.waitForEvent(
      (event) => event.sessionId === 'claude-bg'
        && event.type === 'background_task.updated'
        && event.data?.state === 'done',
    )
    expect(done.data).toMatchObject({
      taskId: 'task-bg',
      kind: 'command',
      label: 'Run server',
      state: 'done',
      outputFile: '/tmp/server.log',
      totalTokens: 150,
      backgrounded: false,
    })
    const states = host.eventsFor('claude-bg')
      .filter((event) => event.type === 'background_task.updated')
      .map((event) => event.data?.state)
    expect(states).toContain('working')
    expect(states).toContain('done')

    sdk.state.hold = true
    const held = await host.prompt('claude-bg', 'hold') as { turnId: string }
    sdk.state.query?.push({
      type: 'system', subtype: 'task_started', uuid: 'bg-live', session_id: 'claude-fixture',
      task_id: 'task-live', task_type: 'local_bash', description: 'Live shell',
      is_backgrounded: true,
    })
    await host.waitForEvent(
      (event) => event.sessionId === 'claude-bg'
        && event.type === 'background_task.updated'
        && event.data?.taskId === 'task-live',
    )
    await host.call('session.stopBackgroundTask', { sessionId: 'claude-bg', taskId: 'task-live' })
    expect(sdk.state.query?.stopTask).toHaveBeenCalledWith('task-live')
    await host.cancel('claude-bg', held.turnId)
    await host.waitForEventType('turn.cancelled', 'claude-bg')
    sdk.state.hold = false
  })

  it('routes subagent frames out of the main transcript and settles task state', async () => {
    const host = await createHost()
    await host.create('claude-agent')
    await host.prompt('claude-agent', 'use a subagent')
    await host.waitForEventType('turn.completed', 'claude-agent')
    await host.waitForEvent(
      (event) => event.sessionId === 'claude-agent'
        && event.type === 'subagent.updated'
        && event.data?.id === 'task-tool'
        && event.data?.state === 'completed',
    )
    const events = host.eventsFor('claude-agent')
    const updates = events
      .filter((event) => event.type === 'subagent.updated' && event.data?.id === 'task-tool')
      .map((event) => event.data)
    expect(updates.some((data) => data?.state === 'working' && data?.label === 'Inspect code')).toBe(true)
    expect(updates.some((data) => data?.totalTokens === 42 && data?.lastMessage === 'reading files')).toBe(true)
    expect(updates.at(-1)).toMatchObject({
      id: 'task-tool', groupId: 'turn_1', agentType: 'Explore', model: 'claude-haiku',
      state: 'completed', taskId: 'task-agent', totalTokens: 77, lastMessage: 'Found 2 files',
    })
    const childMessage = events.find((event) => event.type === 'message.completed'
      && event.data?.agentId === 'task-tool')
    expect(childMessage?.data).toMatchObject({ text: 'child working', agentId: 'task-tool' })
    const childDelta = events.find((event) => event.type === 'message.delta'
      && event.data?.agentId === 'task-tool')
    expect(childDelta?.data).toMatchObject({ text: 'child ', agentId: 'task-tool' })
    const childTool = events.find((event) => event.type === 'tool.started'
      && event.data?.agentId === 'task-tool')
    expect(childTool?.data).toMatchObject({ toolCallId: 'child-tool-1', name: 'Read', agentId: 'task-tool' })
    const mainMessages = events
      .filter((event) => event.type === 'message.completed' && event.data?.agentId === undefined)
      .map((event) => event.data?.text)
    expect(mainMessages).not.toContain('child working')
    const taskEvents = events.filter((event) => event.type === 'background_task.updated'
      && event.data?.kind === 'agent')
    expect(taskEvents.some((event) => event.data?.state === 'done' && event.data?.agentId === 'task-tool')).toBe(true)
  })

  it('opens an automatic turn when a background notification wakes the model', async () => {
    const host = await createHost()
    await host.create('claude-wake')
    await host.prompt('claude-wake', 'wake up')
    const autoStart = await host.waitForEvent(
      (event) => event.sessionId === 'claude-wake'
        && event.type === 'turn.started'
        && event.data?.auto === true,
    )
    expect(autoStart.turnId).toMatch(/^auto_/)
    const wakeMessage = await host.waitForEvent(
      (event) => event.sessionId === 'claude-wake'
        && event.type === 'message.completed'
        && event.turnId === autoStart.turnId,
    )
    expect(wakeMessage.data).toMatchObject({ text: 'Build finished' })
    await host.waitForEvent(
      (event) => event.sessionId === 'claude-wake'
        && event.type === 'turn.completed'
        && event.turnId === autoStart.turnId,
    )
    const taskEvents = host.eventsFor('claude-wake')
      .filter((event) => event.type === 'background_task.updated' && event.data?.taskId === 'task-wake')
      .map((event) => event.data?.state)
    expect(taskEvents).toContain('done')
  })

  it('reconciles the task roster, skips ambient tasks, and stops all live tasks', async () => {
    const host = await createHost()
    await host.create('claude-roster')
    await host.prompt('claude-roster', 'roster work')
    await host.waitForEvent(
      (event) => event.sessionId === 'claude-roster'
        && event.type === 'background_task.updated'
        && event.data?.taskId === 'task-one'
        && event.data?.state === 'working',
    )
    await host.waitForEventType('turn.completed', 'claude-roster')
    const events = host.eventsFor('claude-roster')
    expect(events.some((event) => event.data?.taskId === 'task-ambient')).toBe(false)
    expect(events.some((event) => event.type === 'background_task.updated'
      && event.data?.taskId === 'task-one'
      && event.data?.kind === 'command'
      && event.data?.label === 'Serve')).toBe(true)

    await host.call('session.stopBackgroundTask', { sessionId: 'claude-roster' })
    expect(sdk.state.query?.stopTask).toHaveBeenCalledWith('task-one')

    sdk.state.query?.push({
      type: 'system', subtype: 'background_tasks_changed', uuid: 'roster-empty',
      session_id: 'claude-fixture', tasks: [],
    })
    const settled = await host.waitForEvent(
      (event) => event.sessionId === 'claude-roster'
        && event.type === 'background_task.updated'
        && event.data?.taskId === 'task-one'
        && event.data?.state === 'idle',
    )
    expect(settled.data).toMatchObject({ state: 'idle', backgrounded: false })
  })

  it('keeps background task identity and stop support across per-turn init frames', async () => {
    const host = await createHost()
    await host.create('claude-turn-init')
    sdk.state.hold = true
    await host.prompt('claude-turn-init', 'background work')
    const query = sdk.state.query
    if (query === null) throw new Error('missing scripted query')
    query.push({
      type: 'system', subtype: 'task_started', uuid: 'turn-task-start',
      session_id: 'claude-fixture', task_id: 'task-turn', task_type: 'local_bash',
      description: 'Long watcher', is_backgrounded: true,
    })
    await host.waitForEvent(
      (event) => event.sessionId === 'claude-turn-init'
        && event.type === 'background_task.updated'
        && event.data?.taskId === 'task-turn'
        && event.data?.state === 'working',
    )
    // The CLI emits init at the start of the next turn while the task keeps running.
    query.push({
      type: 'system', subtype: 'init', uuid: 'init-turn-2',
      session_id: 'claude-fixture',
      apiKeySource: 'none', cwd: process.cwd(), tools: [], mcp_servers: [],
      model: 'fixture-model', permissionMode: 'default', slash_commands: [],
      output_style: 'default',
    })
    await vi.waitFor(() => {
      expect(host.eventsFor('claude-turn-init').filter((event) => event.type === 'session.status'))
        .toHaveLength(2)
    })
    await host.call('session.stopBackgroundTask', { sessionId: 'claude-turn-init' })
    expect(query.stopTask).toHaveBeenCalledWith('task-turn')
    query.push({
      type: 'system', subtype: 'task_notification', uuid: 'turn-task-stop',
      session_id: 'claude-fixture', task_id: 'task-turn', status: 'stopped', summary: 'Stopped',
    })
    const settled = await host.waitForEvent(
      (event) => event.sessionId === 'claude-turn-init'
        && event.type === 'background_task.updated'
        && event.data?.taskId === 'task-turn'
        && event.data?.state === 'idle',
    )
    expect(settled.data).toMatchObject({ id: 'task-turn', state: 'idle', backgrounded: false })
    const taskIds = host.eventsFor('claude-turn-init')
      .filter((event) => event.type === 'background_task.updated' && event.data?.taskId === 'task-turn')
      .map((event) => event.data?.id)
    expect(taskIds.every((id) => id === 'task-turn')).toBe(true)
  })
})
