import { createTerminalTicket, type TerminalTicket } from '../../../api/ws-tickets'
import type { SessionState } from '../../../types/session'

export type TerminalPhase =
  | 'connecting'
  | 'attached'
  | 'streaming'
  | 'ended'
  | 'error'
  | 'disconnected'

export interface TerminalStatus {
  phase: TerminalPhase
  sessionState: SessionState | null
  message: string | null
  code: string | null
  exitCode: number | null
  exitRequested: boolean
  exitKnown: boolean
  truncated: boolean
  /** Bytes already evicted from the host's scrollback before this attach. */
  droppedBytes: number
  /** Bytes dropped for this subscriber after attach. */
  laggedBytes: number
  /** The PTY grid this terminal was attached to. */
  cols: number | null
  rows: number | null
}

/**
 * The terminal is view-only, so the socket abstraction deliberately has no
 * send method. It is impossible for this controller to acquire the input
 * lease, write input, or resize the shared PTY.
 */
export interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  close: (code?: number, reason?: string) => void
}

export interface TerminalControllerOptions {
  hostId: string
  sessionId: string
  onData: (bytes: Uint8Array) => void
  onStatus: (status: TerminalStatus) => void
  requestTicket?: (signal: AbortSignal) => Promise<TerminalTicket>
  createSocket?: (url: string) => SocketLike
  /** Test seam; defaults to window.location. */
  socketOrigin?: string
}

const INITIAL_STATUS: TerminalStatus = {
  phase: 'connecting',
  sessionState: null,
  message: null,
  code: null,
  exitCode: null,
  exitRequested: false,
  exitKnown: false,
  truncated: false,
  droppedBytes: 0,
  laggedBytes: 0,
  cols: null,
  rows: null,
}

function isTerminalState(state: SessionState | null): boolean {
  return state === 'exited' || state === 'failed' || state === 'unavailable'
}

function asSessionState(value: unknown): SessionState | null {
  return value === 'starting' || value === 'live' || value === 'exited'
    || value === 'failed' || value === 'unavailable'
    ? value
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function errorCode(cause: unknown): string | null {
  if (cause !== null && typeof cause === 'object' && 'code' in cause) {
    const code = (cause as { code?: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message
  return 'Unable to connect to the terminal.'
}

export function terminalSocketPath(
  hostId: string,
  sessionId: string,
  ticket: string,
): string {
  const query = new URLSearchParams({ ticket })
  return `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/terminal?${query.toString()}`
}

export function terminalSocketURL(origin: string, path: string): string {
  const url = new URL(path, origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export class TerminalController {
  private readonly options: TerminalControllerOptions
  private readonly abort = new AbortController()
  private readonly requestTicket: (signal: AbortSignal) => Promise<TerminalTicket>
  private readonly createSocket: (url: string) => SocketLike
  private readonly socketOrigin: string

  private status: TerminalStatus = INITIAL_STATUS
  private socket: SocketLike | null = null
  private started = false
  private disposed = false
  private gotAttached = false
  private snapshotDone = false
  private terminalAttach = false
  private failed = false
  private pending: Uint8Array[] = []

  constructor(options: TerminalControllerOptions) {
    this.options = options
    this.requestTicket = options.requestTicket
      ?? ((signal) => createTerminalTicket(options.hostId, options.sessionId, signal))
    this.createSocket = options.createSocket
      ?? ((url) => new WebSocket(url) as unknown as SocketLike)
    this.socketOrigin = options.socketOrigin
      ?? (typeof window !== 'undefined' ? window.location.href : 'http://localhost/')
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.emit()

    void this.requestTicket(this.abort.signal)
      .then((ticket) => {
        if (this.disposed) return
        this.connect(ticket)
      })
      .catch((cause: unknown) => {
        if (this.disposed || this.abort.signal.aborted) return
        this.fail(errorMessage(cause), errorCode(cause))
      })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    this.pending = []
    const socket = this.socket
    this.socket = null
    if (socket) {
      try {
        socket.close(1000)
      } catch {
        // Closing an already-closed socket is harmless.
      }
    }
  }

  private connect(ticket: TerminalTicket): void {
    const path = terminalSocketPath(
      this.options.hostId,
      this.options.sessionId,
      ticket.ticket,
    )
    let socket: SocketLike
    try {
      socket = this.createSocket(terminalSocketURL(this.socketOrigin, path))
    } catch {
      this.fail('Unable to open the terminal connection.')
      return
    }

    this.socket = socket
    socket.onopen = null
    socket.onmessage = (event) => {
      if (this.disposed) return
      this.receive(event.data)
    }
    socket.onerror = null
    socket.onclose = () => {
      if (this.disposed) return
      this.handleClose()
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return
    let frame: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(data)
      if (parsed === null || typeof parsed !== 'object') {
        this.fail('Invalid terminal response.')
        return
      }
      frame = parsed as Record<string, unknown>
    } catch {
      this.fail('Invalid terminal response.')
      return
    }

    switch (frame.type) {
      case 'attached':
        this.handleAttached(frame)
        break
      case 'snapshot':
      case 'data':
        this.handleData(frame)
        break
      case 'snapshotDone':
        this.handleSnapshotDone()
        break
      case 'lagged':
        this.handleLagged(frame)
        break
      case 'exit':
        this.handleExit(frame)
        break
      case 'error':
        this.fail(
          asString(frame.message) ?? 'The terminal connection failed.',
          asString(frame.code),
        )
        break
      default:
        break
    }
  }

  private handleAttached(frame: Record<string, unknown>): void {
    this.gotAttached = true
    const sessionState = asSessionState(frame.state)
    const truncated = frame.truncated === true
    const droppedBytes = asNumber(frame.droppedBytes) ?? 0
    this.terminalAttach = isTerminalState(sessionState)
    this.status = {
      ...this.status,
      phase: 'attached',
      message: null,
      code: null,
      sessionState: sessionState ?? this.status.sessionState,
      truncated,
      droppedBytes,
      cols: asNumber(frame.cols),
      rows: asNumber(frame.rows),
    }
    this.emit()
  }

  private handleData(frame: Record<string, unknown>): void {
    const encoded = asString(frame.dataB64)
    if (encoded === null) {
      this.fail('Invalid terminal data.')
      return
    }
    let bytes: Uint8Array
    try {
      bytes = decodeBase64(encoded)
    } catch {
      this.fail('Invalid terminal data.')
      return
    }
    if (this.snapshotDone) {
      this.write(bytes)
    } else {
      this.pending.push(bytes)
    }
  }

  private handleSnapshotDone(): void {
    if (this.snapshotDone) return
    this.snapshotDone = true
    const pending = this.pending
    this.pending = []
    for (const chunk of pending) this.write(chunk)
    this.status = {
      ...this.status,
      phase: this.terminalAttach ? 'ended' : 'streaming',
    }
    this.emit()
  }

  private handleLagged(frame: Record<string, unknown>): void {
    const dropped = asNumber(frame.droppedBytes) ?? 0
    if (dropped <= 0) return
    this.status = {
      ...this.status,
      laggedBytes: this.status.laggedBytes + dropped,
    }
    this.emit()
  }

  private handleExit(frame: Record<string, unknown>): void {
    this.terminalAttach = true
    this.status = {
      ...this.status,
      phase: 'ended',
      sessionState: this.status.sessionState === 'failed' ? 'failed' : 'exited',
      exitCode: asNumber(frame.exitCode),
      exitRequested: frame.requested === true,
      exitKnown: frame.ok === true,
    }
    this.emit()
    this.closeSocket()
  }

  private handleClose(): void {
    this.socket = null
    if (this.failed || this.terminalAttach || this.status.phase === 'ended') {
      if (this.status.phase === 'attached') {
        this.status = { ...this.status, phase: 'ended' }
        this.emit()
      }
      return
    }
    this.pending = []
    this.status = {
      ...this.status,
      phase: 'disconnected',
      message: this.gotAttached
        ? 'Connection closed.'
        : 'Unable to connect to the terminal.',
    }
    this.emit()
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    try {
      socket.close(1000)
    } catch {
      // Closing an already-closed socket is harmless.
    }
  }

  private fail(message: string, code: string | null = null): void {
    if (this.disposed || this.failed) return
    this.failed = true
    this.pending = []
    this.status = {
      ...this.status,
      phase: 'error',
      message,
      code,
    }
    this.emit()
    this.closeSocket()
  }

  private write(bytes: Uint8Array): void {
    if (this.disposed) return
    this.options.onData(bytes)
  }

  private emit(): void {
    if (this.disposed) return
    this.options.onStatus({ ...this.status })
  }
}
