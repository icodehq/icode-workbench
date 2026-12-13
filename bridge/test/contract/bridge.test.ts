import { afterEach, describe, expect, it } from 'vitest'
import { FakeAdapter } from '../fake-adapter'
import { HostDriver } from '../host-driver'

const drivers: HostDriver[] = []

function driver(): HostDriver {
  const value = new HostDriver([new FakeAdapter()])
  drivers.push(value)
  return value
}

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((value) => value.close()))
})

describe('icode-bridge protocol', () => {
  it('negotiates protocol and adapter capabilities', async () => {
    const host = driver()
    const result = await host.initialize()

    expect(result.protocol).toBe(1)
    expect(result.bridgeVersion).toBe('0.0.0-test')
    expect(result.adapters).toHaveLength(1)
    expect(result.adapters[0]?.harness).toBe('claude')
    expect(result.adapters[0]?.capabilities.permissions).toBe(true)
  })

  it('streams a prompt through permission and completion', async () => {
    const host = driver()
    await host.initialize()
    const requests: string[] = []
    host.setRequestHandler(async (method) => {
      requests.push(method)
      return method === 'permission.request' ? { decision: 'allow' } : {}
    })

    const created = await host.create('ses_1')
    expect(created).toMatchObject({
      sessionId: 'ses_1',
      providerHandle: 'fake:ses_1',
    })

    const prompt = await host.prompt('ses_1', 'hello')
    expect(prompt).toEqual({ turnId: 'turn_1' })

    await host.waitForEventType('message.delta', 'ses_1')
    await host.waitForEventType('turn.completed', 'ses_1')

    const events = host.eventsFor('ses_1')
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining([
      'turn.started',
      'message.delta',
      'tool.started',
      'permission.resolved',
      'tool.completed',
      'message.completed',
      'turn.completed',
    ]))
    expect(events.map((event) => event.seq)).toEqual(
      [...events.map((event) => event.seq)].sort((a, b) => a - b),
    )
    expect(requests).toContain('permission.request')
  })

  it('fails a turn when permission is denied', async () => {
    const host = driver()
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'deny' }))
    await host.create('ses_denied')
    await host.prompt('ses_denied', 'do the thing')
    const failed = await host.waitForEventType('turn.failed', 'ses_denied')
    expect(failed.data).toMatchObject({ reason: 'permission denied' })
  })

  it('asks a question and resumes the turn with the answer', async () => {
    const host = driver()
    await host.initialize()
    host.setRequestHandler(async (method) => {
      if (method === 'permission.request') return { decision: 'allow' }
      if (method === 'question.request') return { answers: ['src/example.ts'] }
      return {}
    })
    await host.create('ses_question')
    await host.prompt('ses_question', 'question: which file?')
    await host.waitForEventType('question.resolved', 'ses_question')
    await host.waitForEventType('turn.completed', 'ses_question')
  })

  it('cancels an active turn', async () => {
    const host = driver()
    await host.initialize()
    host.setRequestHandler(async () => ({ decision: 'allow' }))
    await host.create('ses_cancel')
    await host.prompt('ses_cancel', 'slow work')
    await host.cancel('ses_cancel', 'turn_1')
    const cancelled = await host.waitForEventType('turn.cancelled', 'ses_cancel')
    expect(cancelled.turnId).toBe('turn_1')
  })

  it('cancels while a permission request is pending', async () => {
    const host = driver()
    await host.initialize()
    let permissionSeen: () => void = () => {}
    const permissionStarted = new Promise<void>((resolve) => {
      permissionSeen = resolve
    })
    host.setRequestHandler(async (method) => {
      if (method !== 'permission.request') return {}
      permissionSeen()
      return new Promise(() => {})
    })
    await host.create('ses_pending_permission')
    await host.prompt('ses_pending_permission', 'wait for approval')
    await permissionStarted
    await host.cancel('ses_pending_permission', 'turn_1')
    await host.waitForEventType('turn.cancelled', 'ses_pending_permission')
  })

  it('closes a session and emits its closed status', async () => {
    const host = driver()
    await host.initialize()
    await host.create('ses_close')
    await host.closeSession('ses_close')
    const closed = await host.waitForEvent(
      (event) =>
        event.sessionId === 'ses_close'
        && event.type === 'session.status'
        && event.data?.['state'] === 'closed',
    )
    expect(closed.data).toMatchObject({ state: 'closed' })
  })

  it('answers ping and resumes a fake session', async () => {
    const host = driver()
    await host.initialize()
    await expect(host.call('ping', {})).resolves.toMatchObject({ ok: true })
    await expect(host.resume('ses_resume', 'fake:ses_resume')).resolves.toMatchObject({
      sessionId: 'ses_resume',
      providerHandle: 'fake:ses_resume',
    })
  })

  it('rejects unknown sessions and unsupported methods', async () => {
    const host = driver()
    await host.initialize()
    await expect(host.prompt('missing', 'hello')).rejects.toThrow('session not found')
    await expect(host.call('nope', {})).rejects.toThrow('unknown method')
  })
})
