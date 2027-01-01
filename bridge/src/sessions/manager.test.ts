import { afterEach, describe, expect, it } from 'vitest'
import { AdapterRegistry } from '../adapters/registry'
import type { AgentAdapter, AgentSession } from '../adapters/types'
import type { Capabilities, SessionCreateParams } from '../protocol/types'
import { Logger } from '../process/logs'
import { HostDriver } from '../../test/host-driver'
import { SessionManager } from './manager'

const capabilities: Capabilities = {
  prompt: true,
  steer: false,
  cancel: true,
  permissions: false,
  questions: false,
  images: false,
  models: false,
  resume: true,
  usage: false,
  compaction: false,
  subagents: false,
  commands: false,
}

interface SlowCloseControls {
  closeCalls: number
  closeStarted: () => boolean
  releaseClose: () => void
}

function slowCloseAdapter(): { adapter: AgentAdapter; controls: SlowCloseControls } {
  let started = false
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const controls: SlowCloseControls = {
    closeCalls: 0,
    closeStarted: () => started,
    releaseClose: () => release(),
  }
  const session: AgentSession = {
    providerHandle: 'handle-slow',
    async send() {
      // No prompts in this test.
    },
    async cancel() {
      // No active turns.
    },
    async close() {
      controls.closeCalls += 1
      started = true
      await gate
    },
  }
  const adapter: AgentAdapter = {
    harness: 'claude',
    version: 'test-1',
    capabilities: () => capabilities,
    async create(): Promise<AgentSession> {
      return session
    },
    async resume(): Promise<AgentSession> {
      return session
    },
    async listModels() {
      return []
    },
  }
  return { adapter, controls }
}

function createParams(sessionId: string): SessionCreateParams {
  return { sessionId, harness: 'claude', launch: { cwd: process.cwd() } }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const drivers: HostDriver[] = []

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()))
})

describe('SessionManager.close', () => {
  it('does not resolve or drop the session until session.close finishes', async () => {
    const { adapter, controls } = slowCloseAdapter()
    const registry = new AdapterRegistry([adapter])
    const logger = new Logger('error')
    const manager = new SessionManager(
      registry,
      { request: async () => ({}) },
      logger,
      () => undefined,
    )
    await manager.create(createParams('ses_slow'))
    expect(manager.has('ses_slow')).toBe(true)

    let settled = false
    const closing = manager.close('ses_slow').then(() => {
      settled = true
    })
    await sleep(20)
    expect(controls.closeStarted()).toBe(true)
    expect(settled).toBe(false)
    expect(manager.has('ses_slow')).toBe(true)

    controls.releaseClose()
    await closing
    expect(settled).toBe(true)
    expect(manager.has('ses_slow')).toBe(false)
    expect(controls.closeCalls).toBe(1)
  })

  it('is idempotent for an already closed or unknown session', async () => {
    const { adapter, controls } = slowCloseAdapter()
    const manager = new SessionManager(
      new AdapterRegistry([adapter]),
      { request: async () => ({}) },
      new Logger('error'),
      () => undefined,
    )
    await manager.create(createParams('ses_once'))
    const first = manager.close('ses_once')
    controls.releaseClose()
    await first
    await manager.close('ses_once')
    await manager.close('ses_missing')
    expect(controls.closeCalls).toBe(1)
    expect(manager.has('ses_once')).toBe(false)
  })

  it('keeps the bridge session.close RPC pending until the adapter closes', async () => {
    const { adapter, controls } = slowCloseAdapter()
    const host = new HostDriver([adapter])
    drivers.push(host)
    await host.initialize()
    await host.create('ses_rpc')

    let settled = false
    const closing = host.closeSession('ses_rpc').then((value) => {
      settled = true
      return value
    })
    await sleep(30)
    expect(controls.closeStarted()).toBe(true)
    expect(settled).toBe(false)

    controls.releaseClose()
    expect(await closing).toEqual({ ok: true })
    expect(settled).toBe(true)
  })
})
