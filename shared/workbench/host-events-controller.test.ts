import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalTicket } from '@shared/client/api/ws-tickets'
import {
  HostEventsController,
  hostEventsSocketPath,
  hostEventsSocketURL,
  parseHostEvent,
  type EventsSocketLike,
  type HostEvent,
} from '@shared/workbench/host-events-controller'

class FakeSocket implements EventsSocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  closedWith: number | null = null

  close(code = 1000): void {
    this.closedWith = code
  }

  frame(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) })
  }

  serverClose(): void {
    this.onclose?.()
  }
}

const ticket = (value: string): TerminalTicket => ({
  ticket: value,
  expiresAt: '2026-01-01T00:00:30Z',
})

async function setup() {
  const events: HostEvent[] = []
  const sockets: FakeSocket[] = []
  const urls: string[] = []
  let syncs = 0
  let issued = 0
  const controller = new HostEventsController({
    hostId: 'hst/1',
    socketOrigin: 'https://example.test/app',
    retryDelay: () => 5,
    requestTicket: async () => {
      issued += 1
      return ticket(`ws_${issued}`)
    },
    createSocket: (url) => {
      urls.push(url)
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
    onEvent: (event) => events.push(event),
    onSync: () => {
      syncs += 1
    },
  })
  controller.start()
  await vi.waitFor(() => expect(sockets).toHaveLength(1))
  return {
    controller,
    events,
    sockets,
    urls,
    get socket() {
      const socket = sockets[sockets.length - 1]
      if (!socket) throw new Error('missing socket')
      return socket
    },
    get syncs() {
      return syncs
    },
    get issued() {
      return issued
    },
  }
}

describe('host events controller', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('builds a ticket-only events WebSocket URL', () => {
    const path = hostEventsSocketPath('hst/1', 'ws_a&b')
    expect(path).toBe('/v1/hosts/hst%2F1/events?ticket=ws_a%26b')
    expect(hostEventsSocketURL('https://example.test/app', path))
      .toBe('wss://example.test/v1/hosts/hst%2F1/events?ticket=ws_a%26b')
  })

  it('resynchronizes on ready and forwards typed host events', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'ready' })
    expect(connection.syncs).toBe(1)

    connection.socket.frame({
      type: 'event',
      event: 'host.event',
      payload: {
        kind: 'session.changed',
        session: { id: 'ses_1', worktreeId: 'wt_1' },
      },
    })
    expect(connection.events).toHaveLength(1)
    expect(connection.events[0]).toMatchObject({
      kind: 'session.changed',
      session: { id: 'ses_1', worktreeId: 'wt_1' },
    })

    connection.socket.frame({ type: 'event', event: 'other', payload: {} })
    connection.socket.frame({ type: 'event', event: 'host.event', payload: {} })
    expect(connection.events).toHaveLength(1)
  })

  it('resynchronizes when events were dropped', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'ready' })
    connection.socket.frame({
      type: 'event',
      event: 'host.event',
      payload: { kind: 'lagged', dropped: 12 },
    })

    expect(connection.syncs).toBe(2)
    expect(connection.events[0]).toMatchObject({ kind: 'lagged', dropped: 12 })
  })

  it('reconnects with a fresh ticket after the socket closes', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'ready' })
    expect(connection.issued).toBe(1)

    connection.socket.serverClose()
    await vi.waitFor(() => expect(connection.sockets).toHaveLength(2))
    expect(connection.issued).toBe(2)
    expect(connection.urls[1]).toContain('ticket=ws_2')
  })

  it('closes once and stops reconnecting after dispose', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'ready' })
    connection.controller.dispose()
    expect(connection.socket.closedWith).toBe(1000)

    connection.socket.serverClose()
    await new Promise((resolve) => window.setTimeout(resolve, 20))
    expect(connection.sockets).toHaveLength(1)
  })
})

describe('parseHostEvent', () => {
  it('rejects payloads without a kind and ignores malformed snapshots', () => {
    expect(parseHostEvent(null)).toBeNull()
    expect(parseHostEvent({ kind: 3 })).toBeNull()
    expect(parseHostEvent({
      kind: 'session.changed',
      session: { id: 'ses_1' },
    })).toEqual({
      kind: 'session.changed',
      repo: null,
      worktree: null,
      session: null,
      chat: [],
      removedId: null,
      dropped: 0,
    })
    expect(parseHostEvent({
      kind: 'chat.event',
      chat: [{ sessionId: 'ses_1', type: 'message.delta', ordinal: 0, data: { text: 'hi' } }],
    })?.chat).toEqual([{ sessionId: 'ses_1', type: 'message.delta', ordinal: 0, data: { text: 'hi' } }])
  })
})
