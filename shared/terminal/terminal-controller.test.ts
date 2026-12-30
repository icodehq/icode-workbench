import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  TerminalController,
  type SocketLike,
  type TerminalStatus,
} from './terminal-controller'

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: Record<string, unknown>[] = []

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    this.onclose?.()
  }

  emit(frame: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  attach(): void {
    this.emit({ type: 'attached', state: 'live', cols: 80, rows: 24, truncated: false, droppedBytes: 0 })
    this.emit({ type: 'snapshotDone' })
  }
}

function createController(socket: FakeSocket, statuses: TerminalStatus[]): TerminalController {
  return new TerminalController({
    hostId: 'hst_1',
    sessionId: 'ses_1',
    onData: () => undefined,
    onStatus: (status) => statuses.push(status),
    requestTicket: async () => ({ ticket: 'ticket', expiresAt: '2026-01-01T00:00:00.000Z' }),
    createSocket: () => socket,
    socketOrigin: 'http://127.0.0.1:4173',
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TerminalController input lease', () => {
  it('falls back to none when a lease request gets no reply', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const statuses: TerminalStatus[] = []
    const controller = createController(socket, statuses)
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
    socket.attach()

    controller.requestControl(false)
    expect(socket.sent).toContainEqual({ type: 'lease', action: 'acquire' })
    expect(statuses.at(-1)?.input).toBe('requesting')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(statuses.at(-1)?.input).toBe('none')
    controller.dispose()
  })

  it('keeps the lease and cancels the fallback once granted', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const statuses: TerminalStatus[] = []
    const controller = createController(socket, statuses)
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
    socket.attach()

    controller.requestControl(false)
    socket.emit({ type: 'lease', acquired: true })
    expect(statuses.at(-1)?.input).toBe('held')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(statuses.at(-1)?.input).toBe('held')
    controller.dispose()
  })
})


describe('TerminalController reconnect', () => {
  it('reconnects with a fresh ticket, resets output, and reattaches', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    const tickets: string[] = []
    const statuses: TerminalStatus[] = []
    let resets = 0
    const controller = new TerminalController({
      hostId: 'hst_1',
      sessionId: 'ses_1',
      onData: () => undefined,
      onStatus: (status) => statuses.push(status),
      onReset: () => { resets += 1 },
      requestTicket: async () => {
        tickets.push(`ticket_${tickets.length + 1}`)
        return { ticket: tickets.at(-1)!, expiresAt: '2026-01-01T00:00:00.000Z' }
      },
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      socketOrigin: 'http://127.0.0.1:4173',
    })
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(1)
    sockets[0]!.attach()
    expect(statuses.at(-1)?.phase).toBe('streaming')

    // Host handover / API restart drops the socket.
    sockets[0]!.close()
    expect(statuses.at(-1)?.phase).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(250)
    expect(sockets).toHaveLength(2)
    expect(tickets).toEqual(['ticket_1', 'ticket_2'])
    sockets[1]!.attach()
    expect(resets).toBe(1)
    expect(statuses.at(-1)?.phase).toBe('streaming')
    controller.dispose()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sockets).toHaveLength(2)
  })

  it('retries ticket creation while the API is restarting', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    let attempts = 0
    const statuses: TerminalStatus[] = []
    const controller = new TerminalController({
      hostId: 'hst_1',
      sessionId: 'ses_1',
      onData: () => undefined,
      onStatus: (status) => statuses.push(status),
      requestTicket: async () => {
        attempts += 1
        if (attempts >= 2 && attempts <= 3) throw new Error('API restarting')
        return { ticket: `ticket_${attempts}`, expiresAt: '2026-01-01T00:00:00.000Z' }
      },
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      socketOrigin: 'http://127.0.0.1:4173',
    })
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(1)
    sockets[0]!.attach()
    // API restart drops the socket and the next two ticket requests fail.
    sockets[0]!.close()
    await vi.advanceTimersByTimeAsync(250)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(2)
    sockets[1]!.attach()
    expect(statuses.at(-1)?.phase).toBe('streaming')
    controller.dispose()
  })
})
