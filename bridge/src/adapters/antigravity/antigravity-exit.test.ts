import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession, SessionContext } from '../types'
import type { LaunchSpec } from '../../protocol/types'
import { Logger } from '../../process/logs'
import { HostDriver } from '../../../test/host-driver'
import { AntigravityAdapter } from './index'

const peerPath = join(dirname(fileURLToPath(import.meta.url)), 'acp-test-peer.mjs')

interface FixtureLogEntry {
  start?: number
  launch?: { argv: string[]; autoUpdateDisabled: string | null; pid: number }
  in?: any
  out?: any
  event?: string
  message?: string
}

const drivers: HostDriver[] = []
const sessions: AgentSession[] = []
let runDir = ''
let logFile = ''
let stateDir = ''
let peerProgram = ''

function createPeerProgram(dir: string): string {
  if (process.platform === 'win32') {
    const path = join(dir, 'agy-test-peer.cmd')
    writeFileSync(path, `@echo off\r\n"${process.execPath}" "${peerPath}" %*\r\n`)
    return path
  }
  const path = join(dir, 'agy-test-peer.sh')
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${peerPath}" "$@"\n`, { mode: 0o755 })
  chmodSync(path, 0o755)
  return path
}

function launch(env: Record<string, string> = {}): LaunchSpec {
  return {
    cwd: process.cwd(),
    program: peerProgram,
    args: [],
    env: {
      ANTIGRAVITY_FIXTURE_LOG: logFile,
      ANTIGRAVITY_FIXTURE_STATE_DIR: stateDir,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      ...env,
    },
  }
}

function readLog(): FixtureLogEntry[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as FixtureLogEntry)
}

function launches(): FixtureLogEntry[] {
  return readLog().filter((entry) => entry.launch !== undefined)
}

function inbound(method: string, start?: number): any[] {
  return readLog()
    .filter((entry) => entry.in?.method === method && (start === undefined || entry.start === start))
    .map((entry) => entry.in)
}

async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function waitForLog(
  predicate: (entries: FixtureLogEntry[]) => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  return waitFor(() => predicate(readLog()), label, timeoutMs)
}

interface RecordedEvent {
  type: string
  turnId?: string
  data?: Record<string, unknown>
}

function waitForEvent<T extends RecordedEvent>(
  events: T[],
  predicate: (event: T) => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const existing = events.find(predicate)
  if (existing !== undefined) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const timer = setInterval(() => {
      const found = events.find(predicate)
      if (found !== undefined) {
        clearInterval(timer)
        resolve(found)
        return
      }
      if (Date.now() >= deadline) {
        clearInterval(timer)
        reject(new Error(`timed out waiting for ${label}`))
      }
    }, 10)
  })
}

function createHost() {
  const logger = new Logger('error')
  const warn = vi.spyOn(logger, 'warn')
  const host = new HostDriver([new AntigravityAdapter()], logger)
  drivers.push(host)
  return { host, warn }
}

async function createSession(
  host: HostDriver,
  sessionId: string,
  env: Record<string, string> = {},
): Promise<unknown> {
  return host.call('session.create', {
    sessionId,
    harness: 'antigravity',
    launch: launch(env),
    permissionMode: 'full-access',
  })
}

interface AdapterRecorder {
  ctx: SessionContext
  events: Array<RecordedEvent>
  logs: Array<{ level: string; message: string; fields?: Record<string, unknown> }>
}

function adapterContext(env: Record<string, string> = {}): AdapterRecorder {
  const events: AdapterRecorder['events'] = []
  const logs: AdapterRecorder['logs'] = []
  const ctx: SessionContext = {
    sessionId: 'ctx-session',
    harness: 'antigravity',
    launch: launch(env),
    model: undefined,
    effort: undefined,
    permissionMode: 'full-access',
    options: {},
    signal: new AbortController().signal,
    emit: (event) => {
      events.push({
        type: event.type,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
        ...(event.data === undefined ? {} : { data: event.data }),
      })
    },
    log: (level, message, fields) => {
      logs.push({
        level,
        message,
        ...(fields === undefined ? {} : { fields }),
      })
    },
    requestPermission: async () => ({ decision: 'allow' }),
    requestQuestion: async () => ({ answers: [] }),
    requestAuth: async () => undefined,
  }
  return { ctx, events, logs }
}

beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'antigravity-exit-'))
  logFile = join(runDir, 'fixture.jsonl')
  stateDir = join(runDir, 'state')
  peerProgram = createPeerProgram(runDir)
})

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close().catch(() => undefined)))
  await Promise.all(drivers.splice(0).map((host) => host.close()))
  rmSync(runDir, { recursive: true, force: true })
})

describe('antigravity idle exit and restart', () => {
  it('reports an idle exit, does not emit session.exited, and auto-restarts on the next prompt', async () => {
    const { host, warn } = createHost()
    await host.initialize()
    await createSession(host, 'ses_idle', {
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
      ANTIGRAVITY_FIXTURE_IDLE_STDERR: 'idle-exit: agy watchdog',
      ANTIGRAVITY_FIXTURE_REPLY_PREFIX: 'AGY-8M3K ',
    })

    const first = await host.prompt('ses_idle', 'first') as { turnId: string }
    const firstReply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_idle'
        && event.type === 'message.completed'
        && event.turnId === first.turnId,
    )
    expect(firstReply.data).toMatchObject({ text: 'AGY-8M3K first' })
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_idle'
        && event.type === 'turn.completed'
        && event.turnId === first.turnId,
    )

    const exited = await host.waitForEvent(
      (event) => event.sessionId === 'ses_idle'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )
    expect(exited.data).toMatchObject({ state: 'agent_exited', code: 1, signal: null })
    expect(String(exited.data?.['reason'])).toBe(
      'Antigravity exited with code 1: idle-exit: agy watchdog',
    )

    const types = host.eventsFor('ses_idle').map((event) => event.type)
    expect(types).not.toContain('session.exited')
    expect(types).not.toContain('turn.failed')

    const exitLog = warn.mock.calls.find(([message]) =>
      String(message).includes('antigravity process exited'))
    expect(exitLog).toBeDefined()
    expect(String(exitLog?.[0])).toContain('Antigravity exited with code 1: idle-exit: agy watchdog')
    expect(exitLog?.[1]).toMatchObject({
      sessionId: 'ses_idle',
      code: 1,
      signal: null,
    })
    await waitForLog(
      (entries) => entries.some((entry) => entry.event === 'idle-exit'),
      'idle exit log entry',
    )
    expect(launches()).toHaveLength(1)

    const second = await host.prompt('ses_idle', 'second') as { turnId: string }
    const secondReply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_idle'
        && event.type === 'message.completed'
        && event.turnId === second.turnId,
      5_000,
    )
    expect(secondReply.data).toMatchObject({ text: 'AGY-8M3K second' })
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_idle'
        && event.type === 'turn.completed'
        && event.turnId === second.turnId,
      5_000,
    )

    expect(host.eventsFor('ses_idle').some((event) => event.type === 'turn.failed')).toBe(false)
    const allLaunches = launches()
    expect(allLaunches).toHaveLength(2)
    expect(allLaunches[1]?.launch?.autoUpdateDisabled).toBe('true')
    expect(allLaunches[1]?.launch?.argv).toEqual(['acp', '--dangerously-skip-permissions'])
    const load = inbound('session/load', 2)
    expect(load).toHaveLength(1)
    expect(load[0]?.params).toEqual({
      sessionId: 'agy-session-1',
      cwd: process.cwd(),
      mcpServers: [],
    })
    const resumedPrompt = inbound('session/prompt', 2)
    expect(resumedPrompt).toHaveLength(1)
    expect(resumedPrompt[0]?.params).toMatchObject({
      sessionId: 'agy-session-1',
      prompt: [{ type: 'text', text: 'second' }],
    })
  })

  it('keeps the exact legacy exit reason when stderr is empty and still restarts', async () => {
    const { host } = createHost()
    await host.initialize()
    await createSession(host, 'ses_empty', {
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
    })
    const first = await host.prompt('ses_empty', 'first') as { turnId: string }
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_empty'
        && event.type === 'turn.completed'
        && event.turnId === first.turnId,
    )
    const exited = await host.waitForEvent(
      (event) => event.sessionId === 'ses_empty'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )
    expect(exited.data?.['reason']).toBe('Antigravity exited with code 1')

    const second = await host.prompt('ses_empty', 'second') as { turnId: string }
    const reply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_empty'
        && event.type === 'message.completed'
        && event.turnId === second.turnId,
      5_000,
    )
    expect(reply.data).toMatchObject({ text: 'reply:second' })
    expect(inbound('session/load', 2)).toHaveLength(1)
    expect(launches()).toHaveLength(2)
  })
})

function expectStreamedThenFailedBeforeRestart(
  host: HostDriver,
  sessionId: string,
  turnId: string,
): void {
  const events = host.eventsFor(sessionId)
  const deltaIndex = events.findIndex((event) =>
    event.type === 'message.delta'
    && String(event.data?.['text'] ?? '').includes('partial-before-exit'))
  const failedIndex = events.findIndex((event) =>
    event.type === 'turn.failed' && event.turnId === turnId)
  expect(deltaIndex).toBeGreaterThanOrEqual(0)
  expect(failedIndex).toBeGreaterThan(deltaIndex)
}

function expectFreshChildResumedSameAcpSession(
  expectedPromptText: string,
): void {
  const allLaunches = launches()
  expect(allLaunches).toHaveLength(2)
  expect(allLaunches[1]?.launch?.pid).not.toBe(allLaunches[0]?.launch?.pid)
  expect(allLaunches[1]?.launch?.autoUpdateDisabled).toBe('true')
  expect(inbound('session/new', 2)).toHaveLength(0)
  const load = inbound('session/load', 2)
  expect(load).toHaveLength(1)
  expect(load[0]?.params).toMatchObject({ sessionId: 'agy-session-1' })
  const resumedPrompt = inbound('session/prompt', 2)
  expect(resumedPrompt).toHaveLength(1)
  expect(resumedPrompt[0]?.params).toMatchObject({
    sessionId: 'agy-session-1',
    prompt: [{ type: 'text', text: expectedPromptText }],
  })
}

describe('antigravity mid-turn exit reporting', () => {
  it('includes the exit code and stderr tail in turn.failed and restarts afterwards', async () => {
    const { host, warn } = createHost()
    await host.initialize()
    await createSession(host, 'ses_mid', {
      ANTIGRAVITY_FIXTURE_MID_TURN_STDERR: 'boom-stderr: ACP-BOOM-42',
    })
    const first = await host.prompt('ses_mid', 'exit-mid-turn') as { turnId: string }
    const failed = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid'
        && event.type === 'turn.failed'
        && event.turnId === first.turnId,
      5_000,
    )
    expect(failed.data).toMatchObject({
      reason: 'Antigravity exited with code 1: boom-stderr: ACP-BOOM-42',
    })
    const exited = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )
    expect(exited.data).toMatchObject({
      state: 'agent_exited',
      reason: 'Antigravity exited with code 1: boom-stderr: ACP-BOOM-42',
      code: 1,
      signal: null,
    })
    expectStreamedThenFailedBeforeRestart(host, 'ses_mid', first.turnId)
    expect(host.eventsFor('ses_mid').some((event) => event.type === 'session.exited')).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('boom-stderr: ACP-BOOM-42'),
      expect.objectContaining({
        sessionId: 'ses_mid',
        code: 1,
        signal: null,
        turnId: first.turnId,
      }),
    )

    const second = await host.prompt('ses_mid', 'after exit') as { turnId: string }
    const reply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid'
        && event.type === 'message.completed'
        && event.turnId === second.turnId,
      5_000,
    )
    expect(reply.data).toMatchObject({ text: 'reply:after exit' })
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid'
        && event.type === 'turn.completed'
        && event.turnId === second.turnId,
    )
    expectFreshChildResumedSameAcpSession('after exit')
  })

  it('reports a silent mid-turn exit with the exact legacy reason and restarts afterwards', async () => {
    const { host, warn } = createHost()
    await host.initialize()
    await createSession(host, 'ses_mid_silent')
    const first = await host.prompt('ses_mid_silent', 'exit-no-stderr') as { turnId: string }
    const failed = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid_silent'
        && event.type === 'turn.failed'
        && event.turnId === first.turnId,
      5_000,
    )
    expect(failed.data).toMatchObject({ reason: 'Antigravity exited with code 1' })
    const exited = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid_silent'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )
    expect(exited.data).toMatchObject({
      state: 'agent_exited',
      reason: 'Antigravity exited with code 1',
      code: 1,
      signal: null,
    })
    expectStreamedThenFailedBeforeRestart(host, 'ses_mid_silent', first.turnId)
    expect(host.eventsFor('ses_mid_silent').some((event) => event.type === 'session.exited')).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'antigravity process exited: Antigravity exited with code 1'),
      expect.objectContaining({
        sessionId: 'ses_mid_silent',
        code: 1,
        signal: null,
        turnId: first.turnId,
      }),
    )

    const second = await host.prompt('ses_mid_silent', 'after silent exit') as { turnId: string }
    const reply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid_silent'
        && event.type === 'message.completed'
        && event.turnId === second.turnId,
      5_000,
    )
    expect(reply.data).toMatchObject({ text: 'reply:after silent exit' })
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_mid_silent'
        && event.type === 'turn.completed'
        && event.turnId === second.turnId,
    )
    expectFreshChildResumedSameAcpSession('after silent exit')
  })
})

describe('antigravity restart failure reporting', () => {
  it('combines the original exit detail and stderr tail with the restart error', async () => {
    const { host } = createHost()
    await host.initialize()
    await createSession(host, 'ses_restart_fail', {
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
      ANTIGRAVITY_FIXTURE_IDLE_STDERR: 'idle-tail: ACP-IDLE-1A',
      ANTIGRAVITY_FIXTURE_FAIL_STARTS: '2',
      ANTIGRAVITY_FIXTURE_FAIL_STDERR: 'ACP-FAIL-7Q2Z: invalid session state',
    })
    const first = await host.prompt('ses_restart_fail', 'first') as { turnId: string }
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_restart_fail'
        && event.type === 'turn.completed'
        && event.turnId === first.turnId,
    )
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_restart_fail'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )

    const second = await host.prompt('ses_restart_fail', 'second') as { turnId: string }
    const failed = await host.waitForEvent(
      (event) => event.sessionId === 'ses_restart_fail'
        && event.type === 'turn.failed'
        && event.turnId === second.turnId,
      5_000,
    )
    const reason = String(failed.data?.['reason'])
    expect(reason).toContain('Antigravity exited with code 1: idle-tail: ACP-IDLE-1A')
    expect(reason).toContain('ACP-FAIL-7Q2Z: invalid session state')
    expect(reason.toLowerCase()).toContain('restart failed')
    expect(host.eventsFor('ses_restart_fail').some((event) => event.type === 'session.exited')).toBe(false)
    expect(launches()).toHaveLength(2)
  })

  it('attempts a fresh restart on the next prompt instead of replaying the cached error', async () => {
    const { host } = createHost()
    await host.initialize()
    await createSession(host, 'ses_retry', {
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
      ANTIGRAVITY_FIXTURE_IDLE_STDERR: 'idle-tail: ACP-IDLE-1A',
      ANTIGRAVITY_FIXTURE_FAIL_STARTS: '2',
      ANTIGRAVITY_FIXTURE_FAIL_STDERR: 'ACP-FAIL-ONCE',
    })
    const first = await host.prompt('ses_retry', 'first') as { turnId: string }
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_retry'
        && event.type === 'turn.completed'
        && event.turnId === first.turnId,
    )
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_retry'
        && event.type === 'session.status'
        && event.data?.['state'] === 'agent_exited',
      3_000,
    )

    const second = await host.prompt('ses_retry', 'second') as { turnId: string }
    const failed = await host.waitForEvent(
      (event) => event.sessionId === 'ses_retry'
        && event.type === 'turn.failed'
        && event.turnId === second.turnId,
      5_000,
    )
    expect(String(failed.data?.['reason'])).toContain('ACP-FAIL-ONCE')
    expect(launches()).toHaveLength(2)

    const third = await host.prompt('ses_retry', 'third') as { turnId: string }
    const reply = await host.waitForEvent(
      (event) => event.sessionId === 'ses_retry'
        && event.type === 'message.completed'
        && event.turnId === third.turnId,
      5_000,
    )
    expect(reply.data).toMatchObject({ text: 'reply:third' })
    await host.waitForEvent(
      (event) => event.sessionId === 'ses_retry'
        && event.type === 'turn.completed'
        && event.turnId === third.turnId,
    )
    expect(launches()).toHaveLength(3)
    expect(inbound('session/load', 3)).toHaveLength(1)
  })
})

describe('antigravity adapter restart boundaries', () => {
  it('single-flights concurrent sends into one respawn and one session/load', async () => {
    const { ctx, events } = adapterContext({
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
      ANTIGRAVITY_FIXTURE_IDLE_STDERR: 'idle-exit: single-flight',
    })
    const session = await new AntigravityAdapter().create(ctx, {
      sessionId: 'ctx-concurrent',
      harness: 'antigravity',
      launch: ctx.launch,
      permissionMode: 'full-access',
    })
    sessions.push(session)

    await session.send({ text: 'first' }, 'turn_1')
    await waitForEvent(
      events,
      (event) => event.type === 'turn.completed' && event.turnId === 'turn_1',
      'first turn completed',
    )
    await waitForEvent(
      events,
      (event) => event.type === 'session.status' && event.data?.['state'] === 'agent_exited',
      'idle exit status',
    )
    await waitForLog((entries) => entries.some((entry) => entry.event === 'idle-exit'), 'idle exit')

    await Promise.all([
      session.send({ text: 'one' }, 'turn_2'),
      session.send({ text: 'two' }, 'turn_3'),
    ])
    await waitForEvent(
      events,
      (event) => event.type === 'turn.completed' && event.turnId === 'turn_3',
      'second turn completed',
    )
    expect(events.some((event) => event.type === 'turn.failed')).toBe(false)
    expect(launches()).toHaveLength(2)
    expect(inbound('session/load')).toHaveLength(1)
    expect(inbound('session/load')[0]?.params?.sessionId).toBe('agy-session-1')
    const promptSessionIds = inbound('session/prompt', 2).map((frame) => frame.params?.sessionId)
    expect(promptSessionIds).toEqual(['agy-session-1', 'agy-session-1'])
  })

  it('does not restart after an explicit close and closes promptly', async () => {
    const { ctx, events } = adapterContext()
    const session = await new AntigravityAdapter().create(ctx, {
      sessionId: 'ctx-close',
      harness: 'antigravity',
      launch: ctx.launch,
      permissionMode: 'full-access',
    })
    sessions.push(session)
    expect(launches()).toHaveLength(1)

    const started = Date.now()
    await session.close()
    expect(Date.now() - started).toBeLessThan(1_500)
    await session.close()

    await session.send({ text: 'after close' }, 'turn_after')
    const failed = events.find((event) =>
      event.type === 'turn.failed' && event.turnId === 'turn_after')
    expect(failed?.data).toMatchObject({ reason: 'Antigravity session is closed' })
    expect(launches()).toHaveLength(1)
    expect(inbound('session/load')).toHaveLength(0)
  })

  it('closes promptly after an idle exit without respawning', async () => {
    const { ctx, events } = adapterContext({
      ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS: '1',
      ANTIGRAVITY_FIXTURE_IDLE_STDERR: 'idle-exit: closed later',
    })
    const session = await new AntigravityAdapter().create(ctx, {
      sessionId: 'ctx-dead-close',
      harness: 'antigravity',
      launch: ctx.launch,
      permissionMode: 'full-access',
    })
    sessions.push(session)
    await session.send({ text: 'first' }, 'turn_1')
    await waitForEvent(
      events,
      (event) => event.type === 'turn.completed' && event.turnId === 'turn_1',
      'first turn completed',
    )
    await waitForEvent(
      events,
      (event) => event.type === 'session.status' && event.data?.['state'] === 'agent_exited',
      'idle exit status',
    )
    await waitForLog((entries) => entries.some((entry) => entry.event === 'idle-exit'), 'idle exit')

    const started = Date.now()
    await session.close()
    expect(Date.now() - started).toBeLessThan(1_500)
    await session.send({ text: 'after close' }, 'turn_after')
    expect(events.some((event) =>
      event.type === 'turn.failed' && event.turnId === 'turn_after')).toBe(true)
    expect(launches()).toHaveLength(1)
    expect(inbound('session/load')).toHaveLength(0)
  })
})
