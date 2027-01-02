import { describe, expect, it, vi } from 'vitest'
import {
  FilesWatchController,
  filesWatchPath,
  filesWatchURL,
  type FilesWatchSocketLike,
} from '@shared/workbench/files/files-watch-controller'

class FakeSocket implements FilesWatchSocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []
  closed = false

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.onclose?.()
  }

  frame(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) })
  }

  open(): void {
    this.onopen?.()
  }
}

describe('FilesWatchController', () => {
  it('sends roots after ready and relays change batches', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const states: string[] = []
    const batches: string[][] = []
    const sync = vi.fn()
    const controller = new FilesWatchController({
      hostId: 'hst_1',
      worktreeId: 'wt_1',
      requestTicket: async () => ({ ticket: 'ticket', expiresAt: '' }),
      createSocket: () => socket,
      onEvent: (batch) => batches.push(batch.paths),
      onSync: sync,
      onState: (state) => states.push(state),
    })
    controller.setRoots(['', 'src'])
    controller.start()
    await vi.runOnlyPendingTimersAsync()
    expect(socket.sent).toEqual([])

    socket.frame({ type: 'ready', mode: 'watch' })
    expect(sync).toHaveBeenCalledTimes(1)
    expect(states).toContain('watch')
    expect(JSON.parse(socket.sent[0] ?? '{}')).toEqual({ type: 'roots', roots: ['', 'src'] })

    socket.frame({
      type: 'event',
      event: 'file.changed',
      payload: { worktreeId: 'wt_1', paths: ['src/a.ts'], rescan: false, revision: 1 },
    })
    expect(batches).toEqual([['src/a.ts']])

    controller.setRoots([''])
    expect(JSON.parse(socket.sent[1] ?? '{}')).toEqual({ type: 'roots', roots: [''] })
    controller.stop()
    vi.useRealTimers()
  })

  it('falls back to polling when the socket closes', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const states: string[] = []
    const sync = vi.fn()
    const controller = new FilesWatchController({
      hostId: 'hst_1',
      worktreeId: 'wt_1',
      requestTicket: async () => ({ ticket: 'ticket', expiresAt: '' }),
      createSocket: () => socket,
      onEvent: () => {},
      onSync: sync,
      onState: (state) => states.push(state),
      pollInterval: 1000,
      retryDelay: () => 60_000,
    })
    controller.start()
    await vi.runOnlyPendingTimersAsync()
    socket.frame({ type: 'ready', mode: 'watch' })
    sync.mockClear()

    socket.onclose?.()
    expect(states).toContain('poll')
    await vi.advanceTimersByTimeAsync(1000)
    expect(sync).toHaveBeenCalled()
    controller.stop()
    vi.useRealTimers()
  })

  it('builds the watch URL and path', () => {
    expect(filesWatchPath('hst/1', 'wt/1', 'ticket')).toBe(
      '/v1/hosts/hst%2F1/worktrees/wt%2F1/files/watch?ticket=ticket',
    )
    expect(filesWatchURL('https://example.test/app', '/v1/x')).toBe('wss://example.test/v1/x')
  })

  it('uses onPoll for polling fallback and reports reconnect readiness', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    const sync = vi.fn()
    const poll = vi.fn()
    const controller = new FilesWatchController({
      hostId: 'hst_1',
      worktreeId: 'wt_1',
      requestTicket: async () => ({ ticket: 'ticket', expiresAt: '' }),
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      onEvent: () => {},
      onSync: sync,
      onPoll: poll,
      pollInterval: 1000,
      retryDelay: () => 500,
    })
    controller.start()
    await vi.runOnlyPendingTimersAsync()
    sockets[0]?.frame({ type: 'ready', mode: 'watch' })
    expect(sync).toHaveBeenLastCalledWith('connect')
    expect(sync).toHaveBeenCalledTimes(1)

    sockets[0]?.onclose?.()
    await vi.advanceTimersByTimeAsync(2000)
    expect(poll).toHaveBeenCalledTimes(2)
    expect(sync).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(500)
    await vi.runOnlyPendingTimersAsync()
    sockets[1]?.frame({ type: 'ready', mode: 'watch' })
    expect(sync).toHaveBeenLastCalledWith('reconnect')
    expect(sync).toHaveBeenCalledTimes(2)
    controller.stop()
    vi.useRealTimers()
  })
})
