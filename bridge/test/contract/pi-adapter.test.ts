import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { PiAdapter } from '../../src/adapters/pi'
import type { BridgeEvent } from '../../src/protocol/types'
import { HostDriver } from '../host-driver'

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'pi-rpc-child.mjs',
)

const drivers: HostDriver[] = []

function launch() {
  return {
    cwd: process.cwd(),
    program: process.execPath,
    args: [fixture],
  }
}

async function createHost(): Promise<HostDriver> {
  const host = new HostDriver([new PiAdapter()])
  drivers.push(host)
  await host.initialize()
  return host
}

async function createSession(host: HostDriver, sessionId: string): Promise<unknown> {
  return host.call('session.create', {
    sessionId,
    harness: 'pi',
    launch: launch(),
  })
}

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
})

describe('pi adapter contract', () => {
  it('maps rpc output into protocol events and completes the turn', async () => {
    const host = await createHost()
    const created = await createSession(host, 'pi-basic') as {
      providerHandle?: string
    }
    expect(created.providerHandle).toBe('/tmp/pi-fixture-session.jsonl')

    await host.prompt('pi-basic', 'hello')
    const completed = await host.waitForEventType('message.completed', 'pi-basic')
    expect(completed.data).toMatchObject({ text: 'OK' })
    const turn = await host.waitForEventType('turn.completed', 'pi-basic')
    expect(turn.data).toMatchObject({ stopReason: 'end_turn' })

    const types = host.eventsFor('pi-basic').map((event) => event.type)
    expect(types).toContain('turn.started')
    expect(types).toContain('message.delta')
    expect(types.filter((type) => type === 'message.delta')).toHaveLength(2)
    expect(types.indexOf('message.completed')).toBeLessThan(types.indexOf('turn.completed'))
  })

  it('journals a finished thinking block from the message end', async () => {
    const host = await createHost()
    await createSession(host, 'pi-think')
    await host.prompt('pi-think', 'think please')
    const reasoning = await host.waitForEventType('reasoning.completed', 'pi-think')
    expect(reasoning.data).toMatchObject({ text: 'pondering' })
    await host.waitForEventType('turn.completed', 'pi-think')
    const types = host.eventsFor('pi-think').map((event) => event.type)
    expect(types.indexOf('reasoning.completed')).toBeLessThan(types.indexOf('message.completed'))
  })

  it('accepts only the implicit full-access mode at creation', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'pi-full-access',
      harness: 'pi',
      launch: launch(),
      permissionMode: 'full-access',
    })
    await expect(host.call('session.setPermissionMode', {
      sessionId: 'pi-full-access',
      mode: 'ask',
    })).rejects.toThrow(/permission mode is not supported/)
    await expect(host.call('session.create', {
      sessionId: 'pi-bad-mode',
      harness: 'pi',
      launch: launch(),
      permissionMode: 'ask',
    })).rejects.toThrow(/permission mode is not supported/)
  })

  it('routes a pi confirm dialog through permission.request', async () => {
    const host = await createHost()
    const permissionRequests: Array<Record<string, unknown>> = []
    host.setRequestHandler(async (method, params) => {
      if (method === 'permission.request') {
        permissionRequests.push(params)
        return { decision: 'allow' }
      }
      return {}
    })
    await createSession(host, 'pi-permission')

    await host.prompt('pi-permission', 'permission please')
    const requested = await host.waitForEventType('permission.requested', 'pi-permission')
    expect(requested.data).toMatchObject({ requestId: 'pi_confirm-1' })
    await host.waitForEventType('turn.completed', 'pi-permission')

    expect(permissionRequests).toHaveLength(1)
    expect(permissionRequests[0]).toMatchObject({
      sessionId: 'pi-permission',
      requestId: 'pi_confirm-1',
      title: 'Allow the fixture action?',
    })
    const completed = host.eventsFor('pi-permission').find(
      (event: BridgeEvent) => event.type === 'message.completed',
    )
    expect(completed?.data).toMatchObject({ text: 'OK' })
  })

  it('maps tool execution events', async () => {
    const host = await createHost()
    await createSession(host, 'pi-tools')
    await host.prompt('pi-tools', 'tools please')
    await host.waitForEventType('turn.completed', 'pi-tools')

    const events = host.eventsFor('pi-tools')
    expect(events.find((event) => event.type === 'tool.started')?.data)
      .toMatchObject({ toolCallId: 'tool-1', name: 'bash', input: { command: 'ls' } })
    expect(events.find((event) => event.type === 'tool.updated')?.data)
      .toMatchObject({ toolCallId: 'tool-1', result: 'files' })
    expect(events.find((event) => event.type === 'tool.completed')?.data)
      .toMatchObject({ toolCallId: 'tool-1', isError: false, result: 'files' })
  })

  it('routes a pi select dialog through question.request', async () => {
    const host = await createHost()
    const questionRequests: Array<Record<string, unknown>> = []
    host.setRequestHandler(async (method, params) => {
      if (method === 'question.request') {
        questionRequests.push(params)
        return { answers: ['A'] }
      }
      return {}
    })
    await createSession(host, 'pi-question')

    await host.prompt('pi-question', 'question please')
    const requested = await host.waitForEventType('question.requested', 'pi-question')
    expect(requested.data).toMatchObject({
      requestId: 'pi_select-1',
      question: 'Pick a fixture option',
      options: [{ label: 'A' }, { label: 'B' }],
    })
    const resolved = await host.waitForEventType('question.resolved', 'pi-question')
    expect(resolved.data).toMatchObject({ answers: ['A'] })
    await host.waitForEventType('turn.completed', 'pi-question')

    expect(questionRequests).toHaveLength(1)
    expect(questionRequests[0]).toMatchObject({
      sessionId: 'pi-question',
      requestId: 'pi_select-1',
      question: 'Pick a fixture option',
    })
  })

  it('cancels an active pi turn without completing it', async () => {
    const host = await createHost()
    await createSession(host, 'pi-cancel')
    const turn = await host.prompt('pi-cancel', 'abort-wait') as { turnId: string }
    await host.cancel('pi-cancel', turn.turnId)
    await host.waitForEventType('turn.cancelled', 'pi-cancel')

    const types = host.eventsFor('pi-cancel').map((event) => event.type)
    expect(types).toContain('turn.cancelled')
    expect(types).not.toContain('turn.completed')
  })

  it('cancels a turn while a pi dialog is pending', async () => {
    const host = await createHost()
    host.setRequestHandler(async (method) => {
      if (method === 'permission.request') return new Promise(() => {})
      return {}
    })
    await createSession(host, 'pi-dialog-cancel')
    const turn = await host.prompt('pi-dialog-cancel', 'confirm-wait') as { turnId: string }
    await host.waitForEventType('permission.requested', 'pi-dialog-cancel')
    await host.cancel('pi-dialog-cancel', turn.turnId)
    await host.waitForEventType('turn.cancelled', 'pi-dialog-cancel')
    const log = await host.waitForEvent(
      (event) => event.sessionId === 'pi-dialog-cancel'
        && event.type === 'log'
        && String(event.data?.['text']).startsWith('dialog failed:'),
    )
    expect(log.data?.['text']).toContain('dialog failed:')
  })

  it('fails the turn when the pi process exits', async () => {
    const host = await createHost()
    await createSession(host, 'pi-exit')
    await host.prompt('pi-exit', 'exit please')
    const failed = await host.waitForEventType('turn.failed', 'pi-exit', 5_000)
    expect(failed.data).toMatchObject({ reason: 'Pi exited with code 3' })
  })

  it('rejects session creation when pi state cannot be read', async () => {
    const host = await createHost()
    await expect(host.call('session.create', {
      sessionId: 'pi-bad-state',
      harness: 'pi',
      launch: { cwd: process.cwd(), program: process.execPath, args: [fixture, 'bad-state'] },
    })).rejects.toThrow('fixture state failed')
  })

  it('fails the turn on an assistant provider error', async () => {
    const host = await createHost()
    await createSession(host, 'pi-provider-error')
    await host.prompt('pi-provider-error', 'error please')
    const failed = await host.waitForEventType('turn.failed', 'pi-provider-error')
    expect(failed.data).toMatchObject({ reason: 'fixture provider error' })
    expect(host.eventsFor('pi-provider-error').some(
      (event) => event.type === 'turn.completed',
    )).toBe(false)
  })

  it('falls back to agent_end for older pi versions without agent_settled', async () => {
    const host = await createHost()
    await host.call('session.create', {
      sessionId: 'pi-legacy',
      harness: 'pi',
      launch: { cwd: process.cwd(), program: process.execPath, args: [fixture, 'legacy'] },
    })
    await host.prompt('pi-legacy', 'hello')
    await host.waitForEventType('turn.completed', 'pi-legacy', 5_000)
  })

  it('resumes with the reported provider handle', async () => {
    const host = await createHost()
    const created = await createSession(host, 'pi-resume-create') as {
      providerHandle?: string
    }
    expect(created.providerHandle).toBe('/tmp/pi-fixture-session.jsonl')
    await host.closeSession('pi-resume-create')

    await host.call('session.resume', {
      sessionId: 'pi-resume',
      harness: 'pi',
      providerHandle: created.providerHandle,
      launch: launch(),
    })
    await host.prompt('pi-resume', 'hello again')
    const completed = await host.waitForEventType('message.completed', 'pi-resume')
    expect(completed.data).toMatchObject({ text: 'OK' })
    await host.waitForEventType('turn.completed', 'pi-resume')
  })
})
