import { apiPath, socketOrigin } from '@shared/client/api/base'
import { createFilesTicket, type TerminalTicket } from '@shared/client/api/ws-tickets'

export type FilesLiveState = 'off' | 'connecting' | 'watch' | 'poll'

/** `connect` is the first ready on a socket; `reconnect` follows a dropped stream. */
export type FilesSyncReason = 'connect' | 'reconnect'

export interface FilesWatchBatch {
  paths: string[]
  rescan: boolean
}

export interface FilesWatchSocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
}

export interface FilesWatchControllerOptions {
  hostId: string
  worktreeId: string
  onEvent: (batch: FilesWatchBatch) => void
  /** Full reconcile after the first ready or after a dropped stream recovers. */
  onSync: (reason: FilesSyncReason) => void
  /**
   * Polling fallback tick when the socket is unavailable. Callers that omit it
   * keep the legacy behaviour of treating each tick as a full sync.
   */
  onPoll?: () => void
  onState?: (state: FilesLiveState) => void
  requestTicket?: (signal: AbortSignal) => Promise<TerminalTicket>
  createSocket?: (url: string) => FilesWatchSocketLike
  socketOrigin?: string
  retryDelay?: (attempt: number) => number
  pollInterval?: number
}

function defaultRetryDelay(attempt: number): number {
  return Math.min(60_000, 5000 * 2 ** Math.min(attempt, 3))
}

export function filesWatchPath(hostId: string, worktreeId: string, ticket: string): string {
  const query = new URLSearchParams({ ticket })
  return apiPath(`/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/files/watch?${query.toString()}`)
}

export function filesWatchURL(origin: string, path: string): string {
  const url = new URL(path, origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : null
}

function parseFrame(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string') return null
  try {
    return asObject(JSON.parse(value))
  } catch {
    return null
  }
}

/**
 * One worktree file watcher. It prefers the host's fsx watch stream and falls
 * back to periodic reconciliation when the host reports polling or the socket
 * cannot stay up.
 */
export class FilesWatchController {
  private readonly options: FilesWatchControllerOptions
  private readonly requestTicket: (signal: AbortSignal) => Promise<TerminalTicket>
  private readonly createSocket: (url: string) => FilesWatchSocketLike
  private readonly retryDelay: (attempt: number) => number
  private readonly pollInterval: number
  private socket: FilesWatchSocketLike | null = null
  private ticketAbort: AbortController | null = null
  private roots: string[] = []
  private ready = false
  private hadReady = false
  private stopped = false
  private attempt = 0
  private retryTimer: number | null = null
  private pollTimer: number | null = null
  private state: FilesLiveState = 'off'

  constructor(options: FilesWatchControllerOptions) {
    this.options = options
    this.requestTicket = options.requestTicket ?? ((signal) => createFilesTicket(options.hostId, options.worktreeId, signal))
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as FilesWatchSocketLike)
    this.retryDelay = options.retryDelay ?? defaultRetryDelay
    this.pollInterval = options.pollInterval ?? 2000
  }

  start(): void {
    this.stopped = false
    this.hadReady = false
    this.connect()
  }

  setRoots(roots: string[]): void {
    this.roots = [...new Set(roots)].slice(0, 512)
    if (this.ready && this.socket !== null) {
      this.socket.send(JSON.stringify({ type: 'roots', roots: this.roots }))
    }
  }

  stop(): void {
    this.stopped = true
    this.ready = false
    this.hadReady = false
    this.ticketAbort?.abort()
    this.ticketAbort = null
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer)
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer)
    this.retryTimer = null
    this.pollTimer = null
    const socket = this.socket
    this.socket = null
    socket?.close(1000, 'closed')
    this.setState('off')
  }

  private setState(state: FilesLiveState): void {
    if (this.state === state) return
    this.state = state
    this.options.onState?.(state)
  }

  private connect(): void {
    if (this.stopped) return
    this.setState('connecting')
    const abort = new AbortController()
    this.ticketAbort = abort
    void this.requestTicket(abort.signal)
      .then((ticket) => {
        if (this.stopped || abort.signal.aborted) return
        const origin = this.options.socketOrigin ?? socketOrigin()
        const socket = this.createSocket(filesWatchURL(origin, filesWatchPath(
          this.options.hostId, this.options.worktreeId, ticket.ticket,
        )))
        this.socket = socket
        socket.onopen = () => {
          if (this.stopped) return
        }
        socket.onmessage = (event) => {
          if (this.socket !== socket) return
          this.handleFrame(event.data)
        }
        socket.onerror = () => this.disconnected(socket)
        socket.onclose = () => this.disconnected(socket)
      })
      .catch(() => {
        if (this.stopped) return
        this.beginPolling()
        this.scheduleRetry()
      })
  }

  private handleFrame(data: unknown): void {
    const frame = parseFrame(data)
    if (frame === null || this.stopped) return
    switch (frame.type) {
      case 'ready': {
        const reason: FilesSyncReason = this.hadReady ? 'reconnect' : 'connect'
        this.ready = true
        this.hadReady = true
        this.attempt = 0
        this.stopPolling()
        this.setState(frame.mode === 'poll' ? 'poll' : 'watch')
        if (this.socket !== null) {
          this.socket.send(JSON.stringify({ type: 'roots', roots: this.roots }))
        }
        this.options.onSync(reason)
        return
      }
      case 'event': {
        if (frame.event !== 'file.changed') return
        const payload = asObject(frame.payload)
        if (payload === null) return
        const paths = Array.isArray(payload.paths)
          ? payload.paths.filter((path): path is string => typeof path === 'string')
          : []
        this.options.onEvent({ paths, rescan: payload.rescan === true })
        return
      }
      case 'error': {
        const code = typeof frame.code === 'string' ? frame.code : ''
        if (code === 'watch_unsupported' || code === 'watch_limit' || code === 'stream_not_found') {
          this.beginPolling()
        }
        return
      }
      case 'closed':
        return
      default:
        return
    }
  }

  private disconnected(socket: FilesWatchSocketLike): void {
    if (this.stopped || this.socket !== socket) return
    this.ready = false
    this.socket = null
    this.setState('poll')
    this.beginPolling()
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return
    const delay = this.retryDelay(this.attempt)
    this.attempt += 1
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null
      if (!this.stopped) this.connect()
    }, delay)
  }

  private beginPolling(): void {
    if (this.stopped || this.pollTimer !== null) return
    this.setState('poll')
    this.pollTimer = window.setInterval(() => {
      if (this.stopped) return
      if (this.options.onPoll !== undefined) this.options.onPoll()
      else this.options.onSync('reconnect')
    }, this.pollInterval)
  }

  private stopPolling(): void {
    if (this.pollTimer === null) return
    window.clearInterval(this.pollTimer)
    this.pollTimer = null
  }
}
