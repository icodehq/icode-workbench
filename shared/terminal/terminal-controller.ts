import { apiPath, socketOrigin } from '@shared/client/api/base'
import { createTerminalTicket, type TerminalTicket } from '@shared/client/api/ws-tickets'
import type { SessionState } from '@shared/client/types/session'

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
  /** This client's input lease. Only the holder may type or resize the PTY. */
  input: InputLease
}

export type InputLease = 'none' | 'requesting' | 'held' | 'denied'

/**
 * The terminal socket. Output is pushed by the server; input, lease changes,
 * and resizes are client frames over the same connection.
 */
export interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send: (data: string) => void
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
  /** Replaces the built-in English fallback used when no reason is known. */
  unableToConnectMessage?: string
  /**
   * Reconnect automatically with a fresh ticket after a socket/API/host
   * interruption. Defaults to true; the terminal output buffer is reset via
   * onReset before the replayed snapshot is written.
   */
  autoReconnect?: boolean
  /** Clear the terminal buffer before replaying a reconnect snapshot. */
  onReset?: () => void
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
  input: 'none',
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

const INPUT_CHUNK_BYTES = 32 << 10

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function clampDimension(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(1, Math.min(1000, Math.floor(value)))
}

function errorCode(cause: unknown): string | null {
  if (cause !== null && typeof cause === 'object' && 'code' in cause) {
    const code = (cause as { code?: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message
  return fallback
}

export function terminalSocketPath(
  hostId: string,
  sessionId: string,
  ticket: string,
): string {
  const query = new URLSearchParams({ ticket })
  return apiPath(`/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/terminal?${query.toString()}`)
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
  private readonly unableToConnectMessage: string

  private status: TerminalStatus = INITIAL_STATUS
  private socket: SocketLike | null = null
  private started = false
  private disposed = false
  private gotAttached = false
  private snapshotDone = false
  private terminalAttach = false
  private failed = false
  private leaseTimeout: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private reconnectResetPending = false
  private readonly autoReconnect: boolean
  private pending: Uint8Array[] = []

  constructor(options: TerminalControllerOptions) {
    this.options = options
    this.autoReconnect = options.autoReconnect ?? true
    this.requestTicket = options.requestTicket
      ?? ((signal) => createTerminalTicket(options.hostId, options.sessionId, signal))
    this.createSocket = options.createSocket
      ?? ((url) => new WebSocket(url) as unknown as SocketLike)
    this.socketOrigin = options.socketOrigin ?? socketOrigin()
    this.unableToConnectMessage = options.unableToConnectMessage ?? 'Unable to connect to the terminal.'
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.emit()
    void this.openTicketAndConnect(false)
  }

  private async openTicketAndConnect(isReconnect: boolean): Promise<void> {
    try {
      const ticket = await this.requestTicket(this.abort.signal)
      if (this.disposed || this.abort.signal.aborted) return
      this.connect(ticket)
    } catch (cause: unknown) {
      if (this.disposed || this.abort.signal.aborted) return
      const code = errorCode(cause)
      if (isReconnect && this.autoReconnect && code !== 'unauthorized' && code !== 'forbidden') {
        this.scheduleReconnect()
        return
      }
      this.fail(errorMessage(cause, this.unableToConnectMessage), code)
    }
  }

  /**
   * Ask the host for the input lease. `takeover` reassigns it from whichever
   * client currently holds it; otherwise the request is refused politely.
   */
  requestControl(takeover = false): void {
    if (this.disposed || !this.gotAttached || this.terminalAttach) return
    if (this.status.input === 'held' || this.status.input === 'requesting') return
    if (!this.sendFrame({ type: 'lease', action: takeover ? 'takeover' : 'acquire' })) {
      return
    }
    this.status = { ...this.status, input: 'requesting' }
    this.emit()
    // A lost reply must not leave the terminal silently deaf forever: fall
    // back to 'none' so the pane can retry or the user can click again.
    this.clearLeaseTimeout()
    this.leaseTimeout = setTimeout(() => {
      this.leaseTimeout = null
      if (this.disposed || this.status.input !== 'requesting') return
      this.status = { ...this.status, input: 'none' }
      this.emit()
    }, 5000)
  }

  /** Give the lease back so another client can type. */
  releaseControl(): void {
    this.clearLeaseTimeout()
    if (this.disposed || this.status.input === 'none') return
    if (this.status.input === 'held' || this.status.input === 'requesting') {
      this.sendFrame({ type: 'lease', action: 'release' })
    }
    this.status = { ...this.status, input: 'none' }
    this.emit()
  }

  /** Send keystrokes or a paste. Returns false when this client lacks control. */
  sendInput(data: string): boolean {
    if (this.disposed || this.status.input !== 'held' || data.length === 0) {
      return false
    }
    const bytes = new TextEncoder().encode(data)
    for (let offset = 0; offset < bytes.length; offset += INPUT_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + INPUT_CHUNK_BYTES)
      if (!this.sendFrame({ type: 'input', dataB64: encodeBase64(chunk) })) {
        return false
      }
    }
    return true
  }

  /** Resize the shared PTY. Returns false when this client lacks control. */
  resize(cols: number, rows: number): boolean {
    if (this.disposed || this.status.input !== 'held') return false
    return this.sendFrame({
      type: 'resize',
      cols: clampDimension(cols),
      rows: clampDimension(rows),
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearLeaseTimeout()
    this.clearReconnectTimer()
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
    if (this.disposed) return
    this.clearReconnectTimer()
    const hadAttached = this.gotAttached
    if (hadAttached) {
      this.reconnectResetPending = true
    }
    this.gotAttached = false
    this.snapshotDone = false
    this.terminalAttach = false
    this.pending = []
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
      if (this.disposed || this.socket !== socket) return
      this.receive(event.data)
    }
    socket.onerror = null
    socket.onclose = () => {
      if (this.disposed || this.socket !== socket) return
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
      case 'lease':
        this.handleLease(frame)
        break
      case 'exit':
        this.handleExit(frame)
        break
      case 'error':
        this.handleErrorFrame(frame)
        break
      default:
        break
    }
  }

  private handleAttached(frame: Record<string, unknown>): void {
    this.gotAttached = true
    this.reconnectAttempt = 0
    if (this.reconnectResetPending) {
      this.reconnectResetPending = false
      this.options.onReset?.()
    }
    const sessionState = asSessionState(frame.state)
    const truncated = frame.truncated === true
    const droppedBytes = asNumber(frame.droppedBytes) ?? 0
    this.terminalAttach = isTerminalState(sessionState)
    this.status = {
      ...this.status,
      phase: 'attached',
      input: this.terminalAttach ? 'none' : this.status.input,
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

  private handleLease(frame: Record<string, unknown>): void {
    this.clearLeaseTimeout()
    const acquired = frame.acquired === true
    this.status = { ...this.status, input: acquired ? 'held' : 'none' }
    this.emit()
  }

  private clearLeaseTimeout(): void {
    if (this.leaseTimeout !== null) {
      clearTimeout(this.leaseTimeout)
      this.leaseTimeout = null
    }
  }

  private handleErrorFrame(frame: Record<string, unknown>): void {
    this.clearLeaseTimeout()
    const code = asString(frame.code)
    if (code === 'input_lease_held') {
      // Another client owns the input lease. Keep the terminal attached and
      // let the pane offer an explicit takeover.
      this.status = { ...this.status, input: 'denied' }
      this.emit()
      return
    }
    if (this.status.input === 'requesting') {
      // A failed control request — for example because the session just
      // exited — must not tear down a healthy terminal view.
      this.status = { ...this.status, input: 'none' }
      this.emit()
      return
    }
    this.fail(
      asString(frame.message) ?? 'The terminal connection failed.',
      code,
    )
  }

  private handleExit(frame: Record<string, unknown>): void {
    this.clearReconnectTimer()
    this.terminalAttach = true
    this.status = {
      ...this.status,
      phase: 'ended',
      input: 'none',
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
      input: 'none',
      message: this.gotAttached
        ? 'Connection closed.'
        : this.unableToConnectMessage,
    }
    this.emit()
    if (this.autoReconnect) {
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.failed || this.terminalAttach || this.status.phase === 'ended') return
    if (this.reconnectTimer !== null) return
    const delay = Math.min(3000, 250 * 2 ** Math.min(this.reconnectAttempt, 4))
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.disposed || this.failed || this.terminalAttach) return
      void this.openTicketAndConnect(true)
    }, delay)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private sendFrame(frame: Record<string, unknown>): boolean {
    const socket = this.socket
    if (this.disposed || !socket || !this.gotAttached) return false
    try {
      socket.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  private closeSocket(): void {
    this.clearLeaseTimeout()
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
    this.clearLeaseTimeout()
    this.clearReconnectTimer()
    this.pending = []
    this.status = {
      ...this.status,
      phase: 'error',
      input: 'none',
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
