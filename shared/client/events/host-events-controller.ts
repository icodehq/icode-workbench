import { apiPath, socketOrigin } from '@shared/client/api/base'
import { createEventsTicket, type TerminalTicket } from '@shared/client/api/ws-tickets'
import type { ChatEvent } from '@shared/client/types/chat'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'

export type HostEventKind =
  | 'repo.changed'
  | 'repo.removed'
  | 'worktree.changed'
  | 'worktree.removed'
  | 'session.changed'
  | 'session.activity'
  | 'session.removed'
  | 'chat.event'
  | 'lagged'

export interface HostEvent {
  kind: HostEventKind
  repo: Repo | null
  worktree: Worktree | null
  session: Session | null
  chat: ChatEvent[]
  removedId: string | null
  dropped: number
}

export interface EventsSocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  close: (code?: number, reason?: string) => void
}

export interface HostEventsControllerOptions {
  hostId: string
  onEvent: (event: HostEvent) => void
  /** Refetch visible state after a connect or dropped events. */
  onSync: () => void
  requestTicket?: (signal: AbortSignal) => Promise<TerminalTicket>
  createSocket?: (url: string) => EventsSocketLike
  socketOrigin?: string
  retryDelay?: (attempt: number) => number
}

const MAX_RETRY_DELAY_MS = 15_000

function defaultRetryDelay(attempt: number): number {
  return Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(attempt, 4))
}

export function hostEventsSocketPath(hostId: string, ticket: string): string {
  const query = new URLSearchParams({ ticket })
  return apiPath(`/v1/hosts/${encodeURIComponent(hostId)}/events?${query.toString()}`)
}

export function hostEventsSocketURL(origin: string, path: string): string {
  const url = new URL(path, origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function parseRepo(value: unknown): Repo | null {
  const candidate = asObject(value)
  return candidate !== null
    && typeof candidate.id === 'string'
    && typeof candidate.path === 'string'
    ? candidate as unknown as Repo
    : null
}

function parseWorktree(value: unknown): Worktree | null {
  const candidate = asObject(value)
  return candidate !== null
    && typeof candidate.id === 'string'
    && typeof candidate.repoId === 'string'
    ? candidate as unknown as Worktree
    : null
}

function parseSession(value: unknown): Session | null {
  const candidate = asObject(value)
  return candidate !== null
    && typeof candidate.id === 'string'
    && typeof candidate.worktreeId === 'string'
    ? candidate as unknown as Session
    : null
}

function parseChatEvents(value: unknown): ChatEvent[] {
  if (!Array.isArray(value)) return []
  const out: ChatEvent[] = []
  for (const entry of value) {
    const candidate = asObject(entry)
    if (candidate === null) continue
    const sessionId = asString(candidate.sessionId)
    const type = asString(candidate.type)
    if (sessionId === null || type === null) continue
    out.push({
      sessionId,
      type,
      turnId: asString(candidate.turnId) ?? undefined,
      ordinal: asNumber(candidate.ordinal),
      status: asString(candidate.status) ?? undefined,
      data: candidate.data,
    })
  }
  return out
}

export function parseHostEvent(value: unknown): HostEvent | null {
  const payload = asObject(value)
  if (payload === null) return null
  const kind = asString(payload.kind)
  if (kind === null) return null
  return {
    kind: kind as HostEventKind,
    repo: parseRepo(payload.repo),
    worktree: parseWorktree(payload.worktree),
    session: parseSession(payload.session),
    chat: parseChatEvents(payload.chat),
    removedId: asString(payload.removedId),
    dropped: asNumber(payload.dropped),
  }
}

/**
 * One host's live state subscription. The socket only carries server events;
 * reads still go through the normal API. A dropped socket reconnects with
 * backoff and asks the tree to resynchronize, because events during the gap
 * were missed.
 */
export class HostEventsController {
  private readonly options: HostEventsControllerOptions
  private readonly requestTicket: (signal: AbortSignal) => Promise<TerminalTicket>
  private readonly createSocket: (url: string) => EventsSocketLike
  private readonly socketOrigin: string
  private readonly retryDelay: (attempt: number) => number

  private socket: EventsSocketLike | null = null
  private ticketAbort: AbortController | null = null
  private retryTimer: number | null = null
  private attempt = 0
  private connecting = false
  private started = false
  private disposed = false

  constructor(options: HostEventsControllerOptions) {
    this.options = options
    this.requestTicket = options.requestTicket
      ?? ((signal) => createEventsTicket(options.hostId, signal))
    this.createSocket = options.createSocket
      ?? ((url) => new WebSocket(url) as unknown as EventsSocketLike)
    this.socketOrigin = options.socketOrigin ?? socketOrigin()
    this.retryDelay = options.retryDelay ?? defaultRetryDelay
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.connect()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.ticketAbort?.abort()
    this.ticketAbort = null
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.dropSocket()
  }

  private connect(): void {
    if (this.disposed || this.connecting || this.socket !== null) return
    this.connecting = true
    const abort = new AbortController()
    this.ticketAbort = abort
    void this.requestTicket(abort.signal)
      .then((ticket) => {
        this.connecting = false
        if (this.disposed || abort.signal.aborted) return
        this.open(ticket)
      })
      .catch(() => {
        this.connecting = false
        if (this.disposed || abort.signal.aborted) return
        this.scheduleRetry()
      })
  }

  private open(ticket: TerminalTicket): void {
    const path = hostEventsSocketPath(this.options.hostId, ticket.ticket)
    let socket: EventsSocketLike
    try {
      socket = this.createSocket(hostEventsSocketURL(this.socketOrigin, path))
    } catch {
      this.scheduleRetry()
      return
    }
    this.socket = socket
    socket.onopen = null
    socket.onmessage = (event) => {
      if (this.disposed || this.socket !== socket) return
      this.receive(event.data)
    }
    socket.onerror = () => {
      if (this.disposed || this.socket !== socket) return
      this.disconnect()
    }
    socket.onclose = () => {
      if (this.disposed || this.socket !== socket) return
      this.disconnect()
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return
    let frame: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(data)
      const candidate = asObject(parsed)
      if (candidate === null) return
      frame = candidate
    } catch {
      return
    }
    switch (frame.type) {
      case 'ready':
        this.attempt = 0
        this.options.onSync()
        return
      case 'closed':
      case 'error':
        this.disconnect()
        return
      case 'event': {
        if (frame.event !== 'host.event') return
        const event = parseHostEvent(frame.payload)
        if (event === null) return
        if (event.kind === 'lagged') this.options.onSync()
        this.options.onEvent(event)
        return
      }
      default:
        return
    }
  }

  private disconnect(): void {
    if (this.disposed) return
    this.dropSocket()
    this.scheduleRetry()
  }

  private dropSocket(): void {
    const socket = this.socket
    this.socket = null
    if (socket === null) return
    socket.onopen = null
    socket.onmessage = null
    socket.onerror = null
    socket.onclose = null
    try {
      socket.close(1000)
    } catch {
      // Closing an already-closed socket is harmless.
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== null) return
    const delay = this.retryDelay(this.attempt)
    this.attempt += 1
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null
      this.connect()
    }, delay)
  }
}
