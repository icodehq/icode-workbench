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
