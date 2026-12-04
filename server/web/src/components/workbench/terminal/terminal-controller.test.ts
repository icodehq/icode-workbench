import { describe, expect, it, vi } from 'vitest'
import type { TerminalTicket } from '../../../api/ws-tickets'
import {
  TerminalController,
  terminalSocketPath,
  terminalSocketURL,
  type SocketLike,
  type TerminalStatus,
} from './terminal-controller'

class FakeSocket implements SocketLike {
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

  raw(value: unknown): void {
    this.onmessage?.({ data: value })
  }

  serverClose(): void {
    this.onclose?.()
  }
}

const ticket: TerminalTicket = {
  ticket: 'ws_a&b',
  expiresAt: '2026-01-01T00:00:30Z',
}

function bytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text))
}

async function setup(options: {
  waitForSocket?: boolean
  requestTicket?: (signal: AbortSignal) => Promise<TerminalTicket>
} = {}) {
  const writes: number[][] = []
  const statuses: TerminalStatus[] = []
  let socket: FakeSocket | null = null
  let url = ''
  let signal: AbortSignal | null = null
  const request = options.requestTicket ?? (async (nextSignal) => {
    signal = nextSignal
    return ticket
  })
  const controller = new TerminalController({
    hostId: 'hst/1',
    sessionId: 'ses/1',
    socketOrigin: 'https://example.test/app',
    requestTicket: request,
    createSocket: (nextURL) => {
      url = nextURL
      socket = new FakeSocket()
      return socket
    },
    onData: (chunk) => writes.push(Array.from(chunk)),
    onStatus: (status) => statuses.push(status),
  })
  controller.start()
  if (options.waitForSocket !== false) {
    await vi.waitFor(() => expect(socket).not.toBeNull())
  }
  return {
    controller,
    writes,
    statuses,
    get socket() {
      if (!socket) throw new Error('missing socket')
      return socket
    },
    get url() {
      return url
    },
    get signal() {
      return signal
    },
    lastStatus() {
      const status = statuses[statuses.length - 1]
      if (!status) throw new Error('missing status')
      return status
    },
  }
}

describe('terminal controller', () => {
  it('builds a ticket-only WebSocket URL and never adds a resize query', () => {
    const path = terminalSocketPath('hst/1', 'ses/1', 'ws_a&b')
    expect(path).toBe('/v1/hosts/hst%2F1/sessions/ses%2F1/terminal?ticket=ws_a%26b')
    expect(terminalSocketURL('https://example.test/app', path))
      .toBe('wss://example.test/v1/hosts/hst%2F1/sessions/ses%2F1/terminal?ticket=ws_a%26b')
  })

  it('connects with the encoded ticket, no columns or rows', async () => {
    const connection = await setup()
    expect(connection.url).toContain('ticket=ws_a%26b')
    expect(connection.url).not.toContain('cols=')
    expect(connection.url).not.toContain('rows=')
    expect('send' in connection.socket).toBe(false)
    expect(connection.statuses[0]?.phase).toBe('connecting')
  })

  it('buffers snapshots and data until snapshotDone, then flushes in order', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live', cols: 100, rows: 30 })
    expect(connection.lastStatus()).toMatchObject({
      phase: 'attached',
      cols: 100,
      rows: 30,
    })
    connection.socket.frame({ type: 'snapshot', dataB64: btoa('hello') })
    connection.socket.frame({ type: 'data', dataB64: btoa(' world') })
    expect(connection.writes).toEqual([])

    connection.socket.frame({ type: 'snapshotDone' })

    expect(connection.writes).toEqual([bytes('hello'), bytes(' world')])
    expect(connection.lastStatus()).toMatchObject({
      phase: 'streaming',
      sessionState: 'live',
    })

    connection.socket.frame({ type: 'data', dataB64: btoa('!') })
    expect(connection.writes).toEqual([bytes('hello'), bytes(' world'), bytes('!')])
  })

  it('treats an attached exited state as authoritative without an exit frame', async () => {
    const connection = await setup()
    connection.socket.frame({
      type: 'attached',
      state: 'exited',
      truncated: true,
      droppedBytes: 12,
    })
    connection.socket.frame({ type: 'snapshot', dataB64: btoa('final') })
    connection.socket.frame({ type: 'snapshotDone' })

    expect(connection.writes).toEqual([bytes('final')])
    expect(connection.lastStatus()).toMatchObject({
      phase: 'ended',
      sessionState: 'exited',
      truncated: true,
      droppedBytes: 12,
    })

    connection.socket.serverClose()
    expect(connection.lastStatus().phase).toBe('ended')
  })

  it('ends on exit, records the code, and ignores the later close', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live' })
    connection.socket.frame({ type: 'snapshotDone' })
    connection.socket.frame({
      type: 'exit',
      exitCode: 0,
      requested: true,
      ok: true,
    })

    expect(connection.lastStatus()).toMatchObject({
      phase: 'ended',
      sessionState: 'exited',
      exitCode: 0,
      exitRequested: true,
      exitKnown: true,
    })
    expect(connection.socket.closedWith).toBe(1000)

    connection.socket.serverClose()
    expect(connection.lastStatus().phase).toBe('ended')
  })

  it('reports an unexpected close as disconnected', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live' })
    connection.socket.frame({ type: 'snapshotDone' })
    connection.socket.serverClose()

    expect(connection.lastStatus()).toMatchObject({
      phase: 'disconnected',
      message: 'Connection closed.',
    })
  })

  it('surfaces error frames and does not overwrite them with a close', async () => {
    const connection = await setup()
    connection.socket.frame({
      type: 'error',
      code: 'terminal_unavailable',
      message: 'terminal is unavailable',
    })

    expect(connection.lastStatus()).toMatchObject({
      phase: 'error',
      code: 'terminal_unavailable',
      message: 'terminal is unavailable',
    })
    expect(connection.socket.closedWith).toBe(1000)

    connection.socket.serverClose()
    expect(connection.lastStatus().phase).toBe('error')
  })

  it('accumulates lagged bytes without writing a frame', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live' })
    connection.socket.frame({ type: 'snapshotDone' })
    connection.socket.frame({ type: 'lagged', droppedBytes: 10 })
    connection.socket.frame({ type: 'lagged', droppedBytes: 5 })

    expect(connection.writes).toEqual([])
    expect(connection.lastStatus().laggedBytes).toBe(15)
  })

  it('reports malformed base64 as a protocol error', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live' })
    connection.socket.frame({ type: 'snapshot', dataB64: 'not-base64!!' })

    expect(connection.lastStatus().phase).toBe('error')
    expect(connection.lastStatus().message).toBe('Invalid terminal data.')
  })

  it('reports ticket failures with the API code', async () => {
    const failure = Object.assign(new Error('host is offline'), { code: 'host_offline' })
    const connection = await setup({
      requestTicket: async () => Promise.reject(failure),
      waitForSocket: false,
    })
    await vi.waitFor(() => expect(connection.lastStatus().phase).toBe('error'))

    expect(connection.lastStatus()).toMatchObject({
      phase: 'error',
      code: 'host_offline',
      message: 'host is offline',
    })
  })

  it('aborts a pending ticket and ignores its late resolution', async () => {
    let resolveTicket!: (value: TerminalTicket) => void
    const signals: AbortSignal[] = []
    const pending = new Promise<TerminalTicket>((resolve) => {
      resolveTicket = resolve
    })
    const connection = await setup({
      waitForSocket: false,
      requestTicket: (nextSignal) => {
        signals.push(nextSignal)
        return pending
      },
    })
    const signal = signals[0]
    if (!signal) throw new Error('missing abort signal')
    expect(signal.aborted).toBe(false)

    connection.controller.dispose()
    expect(signal.aborted).toBe(true)
    resolveTicket(ticket)
    await Promise.resolve()

    expect(connection.statuses.some((status) => status.phase === 'error')).toBe(false)
  })

  it('closes once and ignores frames after dispose', async () => {
    const connection = await setup()
    connection.socket.frame({ type: 'attached', state: 'live' })
    connection.socket.frame({ type: 'snapshotDone' })
    const writesBefore = connection.writes.length

    connection.controller.dispose()
    connection.socket.frame({ type: 'data', dataB64: btoa('late') })
    connection.socket.serverClose()

    expect(connection.socket.closedWith).toBe(1000)
    expect(connection.writes).toHaveLength(writesBefore)
    expect(connection.lastStatus().phase).toBe('streaming')
  })
})
