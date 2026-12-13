import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodexAppServerAdapter } from '../../src/adapters/codex/app-server'
import { HostDriver } from '../host-driver'

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'codex-appserver-child.mjs',
)

const drivers: HostDriver[] = []
let runDir = ''
let logFile = ''

function readLog(): any[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

function launch() {
  return { cwd: process.cwd(), program: fixture }
}

async function createHost(): Promise<HostDriver> {
  const host = new HostDriver([new CodexAppServerAdapter()])
  drivers.push(host)
  await host.initialize()
  return host
}

beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'codex-appserver-'))
  logFile = join(runDir, 'fixture.jsonl')
  process.env.CODEX_FIXTURE_LOG = logFile
})

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
  delete process.env.CODEX_FIXTURE_LOG
  rmSync(runDir, { recursive: true, force: true })
})

describe('codex app-server adapter contract', () => {
  it('opens a thread and completes a text turn', async () => {
    const host = await createHost()
    const created = await host.call('session.create', {
      sessionId: 'codex-basic',
      harness: 'codex',
      launch: launch(),
    }) as { providerHandle?: string }
    expect(created.providerHandle).toBe('thread-fixture')

    await host.prompt('codex-basic', 'hello')
    const completed = await host.waitForEventType('message.completed', 'codex-basic')
    expect(completed.data).toMatchObject({ text: 'OK', messageId: 'message-1' })
    await host.waitForEventType('turn.completed', 'codex-basic')
    const types = host.eventsFor('codex-basic').map((event) => event.type)
    expect(types).toContain('message.delta')
  })

  it('rejects an unsupported initial permission mode', async () => {
    const host = await createHost()
    await expect(host.call('session.create', {
      sessionId: 'codex-bad-mode',
      harness: 'codex',
      launch: launch(),
      permissionMode: 'accept-edits',
    })).rejects.toThrow(/permission mode is not supported/)
    expect(() => host.eventsFor('codex-bad-mode')).not.toThrow()
    expect(host.eventsFor('codex-bad-mode')).toHaveLength(0)
  })

  it('lists skills from the app server', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'codex-commands',
      harness: 'codex',
      launch: launch(),
    })
    await expect(host.call('commands.list', {
      harness: 'codex',
      sessionId: 'codex-commands',
    })).resolves.toEqual({
      commands: [{
        name: 'fixture-skill',
        description: 'Fixture skill',
        kind: 'skill',
        path: '/fixture/SKILL.md',
        scope: 'repo',
      }],
    })
    const log = readLog()
    expect(log.find((entry) => entry.skills !== undefined)?.skills)
      .toEqual({ cwds: [process.cwd()] })
  })

  it('forwards image attachments as localImage input items', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'codex-images',
      harness: 'codex',
      launch: launch(),
    })
    await host.call('session.prompt', {
      sessionId: 'codex-images',
      input: { text: 'look', attachments: ['/fixture/shot.png'] },
    })
    await host.waitForEventType('turn.completed', 'codex-images')
    const log = readLog()
    expect(log.find((entry) => entry.turn !== undefined)?.turn.input).toEqual([
      { type: 'text', text: 'look', text_elements: [] },
      { type: 'localImage', path: '/fixture/shot.png' },
    ])
  })

  it('steers an active turn through turn/steer', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'codex-steer',
      harness: 'codex',
      launch: launch(),
    })
    await host.prompt('codex-steer', 'hold')
    await host.waitForEventType('turn.started', 'codex-steer')
    for (let attempt = 0; attempt < 100 && !readLog().some((entry) => entry.started !== undefined); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    await expect(host.call('turn.steer', {
      sessionId: 'codex-steer',
      turnId: 'turn_1',
      input: { text: 'more context' },
    })).resolves.toEqual({ ok: true })
    const log = readLog()
    expect(log.find((entry) => entry.steer !== undefined)?.steer).toMatchObject({
      threadId: 'thread-fixture',
      expectedTurnId: 'turn-fixture-1',
      input: [{ type: 'text', text: 'more context' }],
    })
    await host.cancel('codex-steer', 'turn_1')
    await host.waitForEventType('turn.cancelled', 'codex-steer')
  })

  it('answers a command approval request', async () => {
    const host = await createHost()
    host.setRequestHandler(async (method) => {
      if (method === 'permission.request') return { decision: 'allow' }
      return {}
    })
    await host.call('session.create', {
      sessionId: 'codex-permission',
      harness: 'codex',
      launch: launch(),
      permissionMode: 'ask',
    })

    await host.prompt('codex-permission', 'permission please')
    const requested = await host.waitForEventType('permission.requested', 'codex-permission')
    expect(requested.data).toMatchObject({
      requestId: 'codex_approval-1',
      title: 'Run command?',
      command: 'touch fixture.txt',
    })
    await host.waitForEventType('permission.resolved', 'codex-permission')
    await host.waitForEventType('turn.completed', 'codex-permission')

    const log = readLog()
    expect(log.find((entry) => entry.approval !== undefined)?.approval)
      .toEqual({ decision: 'accept' })
    expect(log.find((entry) => entry.turn !== undefined)?.turn)
      .toMatchObject({
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly' },
      })
  })

  it('applies a permission-mode change on the next turn', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'codex-mode',
      harness: 'codex',
      launch: launch(),
    })
    const started = readLog().find((entry) => entry.thread !== undefined)
    expect(started?.thread).toBe('start')
    expect(started?.params).toMatchObject({
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'danger-full-access',
    })

    await expect(host.call('session.setPermissionMode', {
      sessionId: 'codex-mode',
      mode: 'auto',
    })).resolves.toEqual({ mode: 'auto', applied: true })

    await host.prompt('codex-mode', 'hello')
    await host.waitForEventType('turn.completed', 'codex-mode')
    const turn = readLog().find((entry) => entry.turn !== undefined)?.turn
    expect(turn).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: { type: 'workspaceWrite' },
    })
  })

  it('answers a user-input question', async () => {
    const host = await createHost()
    host.setRequestHandler(async (method) => {
      if (method === 'question.request') return { answers: ['A'] }
      return {}
    })
    await host.call('session.create', {
      sessionId: 'codex-question',
      harness: 'codex',
      launch: launch(),
    })

    await host.prompt('codex-question', 'question please')
    const requested = await host.waitForEventType('question.requested', 'codex-question')
    expect(requested.data).toMatchObject({
      requestId: 'codex_choice',
      question: 'Which option?',
      options: [{ label: 'A' }, { label: 'B' }],
    })
    await host.waitForEventType('question.resolved', 'codex-question')
    await host.waitForEventType('turn.completed', 'codex-question')
    expect(readLog().find((entry) => entry.question !== undefined)?.question)
      .toEqual({ answers: { choice: { answers: ['A'] } } })
  })

  it('resumes the provider thread', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'codex-resume-create',
      harness: 'codex',
      launch: launch(),
    })
    await host.closeSession('codex-resume-create')

    const resumed = await host.call('session.resume', {
      sessionId: 'codex-resume',
      harness: 'codex',
      providerHandle: 'thread-resume',
      launch: launch(),
    }) as { providerHandle?: string }
    expect(resumed.providerHandle).toBe('thread-resume')
    expect(readLog().find((entry) => entry.thread === 'resume')?.params)
      .toMatchObject({ threadId: 'thread-resume' })
  })
})
