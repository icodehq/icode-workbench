import { describe, expect, it, vi } from 'vitest'
import type { HostClient } from '../transport/host-client'
import type { SocketHandlers } from '../transport/types'
import { MobileHostEvents, parseMobileHostEvent, subscribeHostSync, publishHostSync } from './host-events'

function fakeClient() {
  let handlers: SocketHandlers | null = null
  const close = vi.fn()
  const openEventSocket = vi.fn(async (_hostId: string, next: SocketHandlers) => {
    handlers = next
    return close
  })
  return {
    client: { openEventSocket } as unknown as HostClient,
    openEventSocket,
    close,
    handlers: () => handlers,
  }
}

describe('parseMobileHostEvent', () => {
  it('parses chat and session events and ignores malformed payloads', () => {
    const event = parseMobileHostEvent({
      kind: 'chat.event',
      chat: [{
        sessionId: 'ses_1',
        turnId: 'trn_1',
        ordinal: 3,
        type: 'message.delta',
        data: { text: 'hi' },
      }],
      session: null,
      removedId: null,
      dropped: 0,
    })
    expect(event?.kind).toBe('chat.event')
    expect(event?.chat).toHaveLength(1)
    expect(event?.chat[0]).toMatchObject({ sessionId: 'ses_1', type: 'message.delta', ordinal: 3 })

    const sessionEvent = parseMobileHostEvent({
      kind: 'session.activity',
      session: { id: 'ses_1', worktreeId: 'wt_1', title: 'Fix', harness: 'claude', state: 'live', updatedAt: '' },
      chat: [],
    })
    expect(sessionEvent?.session?.id).toBe('ses_1')
    expect(sessionEvent?.session?.title).toBe('Fix')
    expect(parseMobileHostEvent({ kind: 'lagged', dropped: 4 })).toMatchObject({ kind: 'lagged', dropped: 4 })
    expect(parseMobileHostEvent(null)).toBeNull()
    expect(parseMobileHostEvent({ kind: '' })).toBeNull()
  })
})

describe('MobileHostEvents', () => {
  it('requests a socket, syncs on ready, dispatches events and closes on dispose', async () => {
    const fake = fakeClient()
    const onEvent = vi.fn()
    const onSync = vi.fn()
    const controller = new MobileHostEvents({
      client: fake.client,
      hostId: 'hst_1',
      onEvent,
      onSync,
    })
    controller.start()
    await vi.waitFor(() => expect(fake.openEventSocket).toHaveBeenCalledWith('hst_1', expect.any(Object)))
    const handlers = fake.handlers()
    expect(handlers).not.toBeNull()
    handlers?.onOpen?.()
    handlers?.onMessage?.(JSON.stringify({ type: 'ready', streamId: 's1' }))
    expect(onSync).toHaveBeenCalledTimes(1)
    handlers?.onMessage?.(JSON.stringify({
      type: 'event',
      streamId: 's1',
      event: 'host.event',
      payload: { kind: 'chat.event', chat: [{ sessionId: 'ses_1', type: 'message.delta', ordinal: 0, data: { text: 'a' } }] },
    }))
    expect(onEvent).toHaveBeenCalledTimes(1)
    const event = onEvent.mock.calls[0]?.[0] as { chat: unknown[] }
    expect(event.chat).toHaveLength(1)
    handlers?.onMessage?.(JSON.stringify({
      type: 'event',
      streamId: 's1',
      event: 'host.event',
      payload: { kind: 'lagged', dropped: 10 },
    }))
    expect(onSync).toHaveBeenCalledTimes(2)
    controller.dispose()
    expect(fake.close).toHaveBeenCalledTimes(1)
    // Events after dispose are ignored.
    handlers?.onMessage?.(JSON.stringify({ type: 'ready' }))
    expect(onSync).toHaveBeenCalledTimes(2)
  })

  it('publishes host sync notifications to subscribers', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeHostSync('hst_1', listener)
    publishHostSync('hst_1')
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    publishHostSync('hst_1')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
