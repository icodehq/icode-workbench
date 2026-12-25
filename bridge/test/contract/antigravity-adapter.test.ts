import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAdapter, parseAntigravityModelListing } from '../../src/adapters/antigravity'
import type { SessionContext } from '../../src/adapters/types'
import { ErrorCodes } from '../../src/protocol/errors'
import type { BridgeEvent, LaunchSpec } from '../../src/protocol/types'
import { HostDriver } from '../host-driver'

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'antigravity-acp-child.mjs',
)

const drivers: HostDriver[] = []
let runDir = ''
let logFile = ''
let fixtureProgram = ''

interface FixtureLogEntry {
  launch?: { argv: string[]; autoUpdateDisabled: string | null }
  in?: any
  out?: any
}

function readLog(path = logFile): FixtureLogEntry[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as FixtureLogEntry)
}

function inbound(path = logFile): any[] {
  return readLog(path).flatMap((entry) => (entry.in === undefined ? [] : [entry.in]))
}

// The adapter always prefixes `acp` (or runs `models`) before launch args, so
// the test seam is an executable wrapper rather than `node <fixture>` args.
function createFixtureProgram(dir: string): string {
  if (process.platform === 'win32') {
    const path = join(dir, 'antigravity-fixture.cmd')
    writeFileSync(path, `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`)
    return path
  }
  const path = join(dir, 'antigravity-fixture.sh')
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 })
  chmodSync(path, 0o755)
  return path
}

function launch(extra: string[] = [], env: Record<string, string> = {}): LaunchSpec {
  return {
    cwd: process.cwd(),
    program: fixtureProgram,
    args: extra,
    env: { ANTIGRAVITY_FIXTURE_LOG: logFile, ...env },
  }
}

function fakeContext(): SessionContext {
  return {
    sessionId: 'ctx-session',
    harness: 'antigravity',
    launch: launch(),
    model: undefined,
    effort: undefined,
    permissionMode: 'ask',
    options: {},
    signal: new AbortController().signal,
    emit: () => undefined,
    requestPermission: async () => ({ decision: 'allow' }),
    requestQuestion: async () => ({ answers: [] }),
    requestAuth: async () => undefined,
  }
}

async function createHost(): Promise<HostDriver> {
  const host = new HostDriver([new AntigravityAdapter()])
  drivers.push(host)
  await host.initialize()
  return host
}

async function createSession(
  host: HostDriver,
  sessionId: string,
  options: { extra?: string[]; env?: Record<string, string>; permissionMode?: string; instructions?: string } = {},
): Promise<unknown> {
  return host.call('session.create', {
    sessionId,
    harness: 'antigravity',
    launch: launch(options.extra, options.env),
    ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
  })
}

async function waitForLog(
  predicate: (entries: FixtureLogEntry[]) => boolean,
  timeoutMs = 2_000,
  path = logFile,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate(readLog(path))) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for fixture log')
}

beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'antigravity-acp-'))
  logFile = join(runDir, 'fixture.jsonl')
  fixtureProgram = createFixtureProgram(runDir)
})

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
  rmSync(runDir, { recursive: true, force: true })
})

describe('antigravity ACP adapter contract', () => {
  it('accepts a compatible initialize handshake and sends launch args, env, and instructions', async () => {
    const host = await createHost()
    const created = await createSession(host, 'agy-create', {
      permissionMode: 'full-access',
      instructions: 'Follow the operator rules.',
    }) as { providerHandle?: string }
    expect(created.providerHandle).toBe('agy-session-1')

    const launchRecord = readLog().find((entry) => entry.launch !== undefined)?.launch
    expect(launchRecord?.argv).toEqual(['acp', '--dangerously-skip-permissions'])
    expect(launchRecord?.autoUpdateDisabled).toBe('true')

    const newSession = inbound().find((frame) => frame.method === 'session/new')
    expect(newSession?.params).toMatchObject({
      cwd: process.cwd(),
      mcpServers: [],
      _meta: { antigravity: { systemPrompt: { append: 'Follow the operator rules.' } } },
    })
  })

  it.each([
    ['old-version', /Antigravity CLI too old; run `agy update`/],
    ['missing-load', /session loading is not supported/],
    ['missing-resume', /session resume is not supported/],
    ['missing-system-prompt', /system prompt instructions are not supported/],
    ['name-mismatch', /Unexpected ACP agent "Other ACP Server"/],
    ['bad-protocol', /Unsupported Antigravity ACP protocol version 2/],
  ])('rejects an incompatible handshake (%s)', async (mode, message) => {
    const host = await createHost()
    await expect(createSession(host, `agy-${mode}`, { extra: [mode] }))
      .rejects.toThrow(message)
  })

  it('maps the auth-required error to a friendly BridgeError', async () => {
    const adapter = new AntigravityAdapter()
    const ctx = fakeContext()
    await expect(adapter.create(ctx, {
      sessionId: 'agy-auth',
      harness: 'antigravity',
      launch: launch(['auth-required']),
    })).rejects.toMatchObject({
      code: ErrorCodes.providerAuth,
      message: expect.stringContaining('agy login'),
    })

    const host = await createHost()
    await expect(createSession(host, 'agy-auth-host', { extra: ['auth-required'] }))
      .rejects.toThrow(/Antigravity CLI is not signed in.*agy login/)
  })

  it('streams thought, message, tool, plan, and usage events and completes the turn', async () => {
    const host = await createHost()
    await createSession(host, 'agy-basic')
    await host.prompt('agy-basic', 'hello')
    await host.waitForEventType('turn.completed', 'agy-basic')

    const events = host.eventsFor('agy-basic')
    const completed = events.find((event: BridgeEvent) => event.type === 'message.completed')
    expect(completed?.data).toMatchObject({ text: 'OK', messageId: 'msg-1' })
    expect(events.filter((event) => event.type === 'message.delta')).toHaveLength(2)
    expect(events.find((event) => event.type === 'reasoning.completed')?.data)
      .toMatchObject({ text: 'pondering' })
    expect(events.find((event) => event.type === 'tool.started')?.data).toMatchObject({
      toolCallId: 'tool-1',
      name: 'run_command',
      input: { command: 'echo hi', cwd: '/tmp/work' },
      command: 'echo hi',
      cwd: '/tmp/work',
    })
    expect(events.find((event) => event.type === 'tool.updated')?.data)
      .toMatchObject({ toolCallId: 'tool-1', status: 'in_progress' })
    expect(events.find((event) => event.type === 'tool.completed')?.data).toMatchObject({
      toolCallId: 'tool-1',
      isError: false,
      output: 'hi\n',
      stdout: 'hi\n',
      exitCode: 0,
    })
    expect(events.find((event) => event.type === 'plan.updated')?.data).toMatchObject({
      steps: [
        { text: 'Step one', status: 'completed' },
        { text: 'Step two', status: 'in_progress' },
      ],
    })
    expect(events.find((event) => event.type === 'usage.updated')?.data)
      .toMatchObject({ usage: { totalTokens: 12, inputTokens: 8, outputTokens: 4 } })
    expect(events.find((event) => event.type === 'turn.completed')?.data)
      .toMatchObject({ stopReason: 'end_turn' })
    const types = events.map((event) => event.type)
    expect(types.indexOf('message.completed')).toBeLessThan(types.indexOf('turn.completed'))
    const promptRequest = inbound().find((frame) => frame.method === 'session/prompt')
    expect(promptRequest?.params).toMatchObject({
      sessionId: 'agy-session-1',
      prompt: [{ type: 'text', text: 'hello' }],
    })
  })

  it.each([
    ['permission please', 'allow', 'allow-once', 'permission-allow.jsonl'],
    ['permission always please', 'always', 'allow-always', 'permission-always.jsonl'],
    ['permission deny please', 'deny', 'reject', 'permission-deny.jsonl'],
    ['permission no-always please', 'always', 'allow-once', 'permission-no-always.jsonl'],
  ])('maps permissions (%s → %s)', async (promptText, decision, expectedOption, fileName) => {
    logFile = join(runDir, fileName)
    const host = await createHost()
    const permissionRequests: Array<Record<string, unknown>> = []
    host.setRequestHandler(async (method, params) => {
      if (method === 'permission.request') {
        permissionRequests.push(params)
        return { decision }
      }
      return {}
    })
    await createSession(host, 'agy-permission')
    await host.prompt('agy-permission', promptText)
    await host.waitForEventType('turn.completed', 'agy-permission')

    expect(permissionRequests).toHaveLength(1)
    expect(permissionRequests[0]).toMatchObject({
      sessionId: 'agy-permission',
      requestId: 'antigravity_tool-perm',
      title: 'Run command?',
      command: 'rm -rf build',
      path: '/tmp/permission',
    })
    if (promptText.includes('no-always')) {
      expect(permissionRequests[0]?.['allowAlways']).toBeUndefined()
      expect(permissionRequests[0]?.['severity']).toBeUndefined()
      expect(permissionRequests[0]?.['description']).toBeUndefined()
    } else {
      expect(permissionRequests[0]).toMatchObject({
        allowAlways: true,
        description: 'Broad access',
        severity: 'warning',
      })
    }
    const response = inbound().find((frame) => frame.id === 900)
    expect(response?.result).toEqual({
      outcome: { outcome: 'selected', optionId: expectedOption },
    })
  })

  it('maps an interaction_ permission request to a question', async () => {
    const host = await createHost()
    const questionRequests: Array<Record<string, unknown>> = []
    host.setRequestHandler(async (method, params) => {
      if (method === 'question.request') {
        questionRequests.push(params)
        return { answers: ['B'] }
      }
      return {}
    })
    await createSession(host, 'agy-question')
    await host.prompt('agy-question', 'question please')
    await host.waitForEventType('turn.completed', 'agy-question')

    expect(questionRequests).toHaveLength(1)
    expect(questionRequests[0]).toMatchObject({
      sessionId: 'agy-question',
      requestId: 'antigravity_interaction_1',
      question: 'Pick a fixture option',
      options: [{ label: 'A' }, { label: 'B' }],
      multiple: false,
      allowOther: false,
    })
    const response = inbound().find((frame) => frame.id === 901)
    expect(response?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt-b' },
    })
    const requested = host.eventsFor('agy-question').find((event) => event.type === 'question.requested')
    expect(requested?.data).toMatchObject({ question: 'Pick a fixture option' })
  })

  it('answers unknown server requests with method-not-found instead of hanging', async () => {
    const host = await createHost()
    await createSession(host, 'agy-unknown')
    await host.prompt('agy-unknown', 'unknown-request please')
    await host.waitForEventType('turn.completed', 'agy-unknown')

    const response = inbound().find((frame) => frame.id === 902)
    expect(response?.error).toMatchObject({
      code: -32601,
      message: 'Method not found: fs/read_text_file',
    })
    expect(host.eventsFor('agy-unknown').find((event) => event.type === 'message.completed')?.data)
      .toMatchObject({ text: 'survived' })
  })

  it('fails a turn with the ACP error text', async () => {
    const host = await createHost()
    await createSession(host, 'agy-error')
    await host.prompt('agy-error', 'error please')
    const failed = await host.waitForEventType('turn.failed', 'agy-error')
    expect(failed.data).toMatchObject({ reason: 'fixture prompt failed: simulated failure' })
  })

  it('cancels an active turn via session/cancel', async () => {
    const host = await createHost()
    await createSession(host, 'agy-cancel')
    const turn = await host.prompt('agy-cancel', 'cancel-wait') as { turnId: string }
    await host.waitForEventType('message.delta', 'agy-cancel')
    await host.cancel('agy-cancel', turn.turnId)
    await host.waitForEventType('turn.cancelled', 'agy-cancel')
    await waitForLog((entries) => entries.some(
      (entry) => entry.in?.method === 'session/cancel'
        && entry.in?.params?.sessionId === 'agy-session-1',
    ))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const types = host.eventsFor('agy-cancel').map((event) => event.type)
    expect(types).toContain('turn.cancelled')
    expect(types).not.toContain('turn.completed')
  })

  it('resumes via session/resume without instructions metadata', async () => {
    const host = await createHost()
    await createSession(host, 'agy-resume-create')
    await host.closeSession('agy-resume-create')
    logFile = join(runDir, 'resume.jsonl')
    const resumed = await host.call('session.resume', {
      sessionId: 'agy-resume',
      harness: 'antigravity',
      providerHandle: 'agy-resumed-1',
      launch: launch(),
      instructions: 'Do not resend on resume.',
    }) as { providerHandle?: string }
    expect(resumed.providerHandle).toBe('agy-resumed-1')

    const resume = inbound().find((frame) => frame.method === 'session/resume')
    expect(resume?.params).toEqual({
      sessionId: 'agy-resumed-1',
      cwd: process.cwd(),
      mcpServers: [],
    })
    expect(resume?.params?._meta).toBeUndefined()
    expect(inbound().some((frame) => frame.method === 'session/new')).toBe(false)

    await host.prompt('agy-resume', 'hello again')
    const completed = await host.waitForEventType('message.completed', 'agy-resume')
    expect(completed.data).toMatchObject({ text: 'OK' })
    await host.waitForEventType('turn.completed', 'agy-resume')
  })

  it('falls back to session/load when session/resume is unsupported', async () => {
    const host = await createHost()
    const resumed = await host.call('session.resume', {
      sessionId: 'agy-load',
      harness: 'antigravity',
      providerHandle: 'agy-load-1',
      launch: launch(['resume-unavailable']),
    }) as { providerHandle?: string }
    expect(resumed.providerHandle).toBe('agy-load-1')
    const methods = inbound().map((frame) => frame.method).filter(Boolean)
    expect(methods).toContain('session/resume')
    expect(methods).toContain('session/load')
    const load = inbound().find((frame) => frame.method === 'session/load')
    expect(load?.params).toEqual({
      sessionId: 'agy-load-1',
      cwd: process.cwd(),
      mcpServers: [],
    })
  })

  it('sends session/close when closing an advertised session', async () => {
    const host = await createHost()
    await createSession(host, 'agy-close')
    await host.closeSession('agy-close')
    await waitForLog((entries) => entries.some(
      (entry) => entry.in?.method === 'session/close'
        && entry.in?.params?.sessionId === 'agy-session-1',
    ))
  })

  it('lists models from agy models and tolerates signed-out output', async () => {
    const adapter = new AntigravityAdapter()
    const models = await adapter.listModels({
      launch: {
        cwd: process.cwd(),
        program: fixtureProgram,
        env: { ANTIGRAVITY_FIXTURE_LOG: logFile },
      },
    })
    expect(models).toEqual([
      { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
      { id: 'gemini-3-flash', label: 'Gemini 3 Flash' },
    ])

    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const signedOut = await adapter.listModels({
        launch: {
          cwd: process.cwd(),
          program: fixtureProgram,
          env: { ANTIGRAVITY_FIXTURE_MODELS_SIGN_IN: '1' },
        },
      })
      expect(signedOut).toEqual([])
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('not signed in'))
    } finally {
      stderr.mockRestore()
    }
  })

  it('parses tab-separated model ids and names', () => {
    expect(parseAntigravityModelListing([
      'gemini-3-pro\tGemini 3 Pro',
      'gemini-3-pro\tDuplicate',
      'gemini-2.5-flash\tGemini 2.5 Flash\tignored',
      'header only',
      '',
    ].join('\n'))).toEqual([{ id: 'gemini-3-pro', label: 'Gemini 3 Pro' }])
  })
})
