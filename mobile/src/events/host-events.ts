import type { ChatEvent } from '@shared/client/types/chat'
import type { HostClient } from '../transport/host-client'
import type { SessionSummary } from '../transport/tree'

export type MobileHostEventKind =
  | 'repo.changed'
  | 'repo.removed'
  | 'worktree.changed'
  | 'worktree.removed'
  | 'session.changed'
  | 'session.activity'
  | 'session.removed'
  | 'chat.event'
  | 'lagged'

export interface MobileHostEvent {
  kind: MobileHostEventKind
  session: SessionSummary | null
  chat: ChatEvent[]
  removedId: string | null
  dropped: number
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function parseSession(value: unknown): SessionSummary | null {
  const candidate = asObject(value)
  if (candidate === null) return null
  if (typeof candidate.id !== 'string' || typeof candidate.worktreeId !== 'string') return null
  return candidate as unknown as SessionSummary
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

export function parseMobileHostEvent(value: unknown): MobileHostEvent | null {
  const payload = asObject(value)
  if (payload === null) return null
  const kind = asString(payload.kind)
  if (kind === null) return null
  return {
    kind: kind as MobileHostEventKind,
    session: parseSession(payload.session),
    chat: parseChatEvents(payload.chat),
    removedId: asString(payload.removedId),
    dropped: asNumber(payload.dropped),
  }
}

const syncListeners = new Map<string, Set<() => void>>()

/** Notify open chat screens that a host's live stream (re)connected. */
export function subscribeHostSync(hostId: string, listener: () => void): () => void {
  let listeners = syncListeners.get(hostId)
  if (listeners === undefined) {
    listeners = new Set()
    syncListeners.set(hostId, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = syncListeners.get(hostId)
    if (current === undefined) return
    current.delete(listener)
    if (current.size === 0) syncListeners.delete(hostId)
  }
}

export function publishHostSync(hostId: string): void {
  const listeners = syncListeners.get(hostId)
  if (listeners === undefined) return
  for (const listener of [...listeners]) listener()
}

const MAX_RETRY_DELAY_MS = 15_000

function defaultRetryDelay(attempt: number): number {
  return Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(attempt, 4))
}

export interface MobileHostEventsOptions {
  client: HostClient
  hostId: string
  onEvent: (event: MobileHostEvent) => void
  /** Refetch visible state after a connect or a dropped stream. */
  onSync: () => void
  onError?: (message: string) => void
  retryDelay?: (attempt: number) => number
}

/**
 * One mobile host's live event subscription. The socket is pinned to the
 * desktop certificate and reconnects with backoff; missed events trigger a
 * sync on reconnect.
 */
export class MobileHostEvents {
  private readonly options: MobileHostEventsOptions
  private readonly retryDelay: (attempt: number) => number
  private socketClose: (() => void) | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0
  private connecting = false
  private disposed = false

  constructor(options: MobileHostEventsOptions) {
    this.options = options
    this.retryDelay = options.retryDelay ?? defaultRetryDelay
  }

  start(): void {
    if (this.disposed) return
    this.connect()
  }

  dispose(): void {
    this.disposed = true
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const close = this.socketClose
    this.socketClose = null
    if (close !== null) {
      try {
        close()
      } catch {
        // Closing an already-closed socket is harmless.
      }
    }
  }

  private connect(): void {
    if (this.disposed || this.connecting || this.socketClose !== null) return
    this.connecting = true
    let active = true
    const down = (): void => {
      if (!active) return
      active = false
      this.connecting = false
      const close = this.socketClose
      this.socketClose = null
      if (close !== null) {
        try {
          close()
        } catch {
          // Ignore close errors.
        }
      }
      if (!this.disposed) this.scheduleRetry()
    }
    void this.options.client.openEventSocket(this.options.hostId, {
      onOpen: () => {
        if (!active) return
        this.attempt = 0
        this.connecting = false
      },
      onMessage: (data) => {
        if (!active) return
        this.receive(data, down)
      },
      onError: (message) => {
        if (!active) return
        this.options.onError?.(message)
        down()
      },
      onClose: down,
    }).then((close) => {
      this.connecting = false
      if (this.disposed || !active) {
        try {
          close()
        } catch {
          // Ignore close errors.
        }
        return
      }
      this.socketClose = close
    }).catch((cause: unknown) => {
      this.connecting = false
      if (this.disposed || !active) return
      active = false
      const code = cause !== null && typeof cause === 'object' && 'code' in cause
        ? String((cause as { code?: unknown }).code)
        : ''
      this.options.onError?.(cause instanceof Error ? cause.message : String(cause))
      if (code !== 'device_revoked') this.scheduleRetry()
    })
  }

  private receive(data: string, down: () => void): void {
    if (this.disposed) return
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
        down()
        return
      case 'event': {
        if (frame.event !== 'host.event') return
        const event = parseMobileHostEvent(frame.payload)
        if (event === null) return
        if (event.kind === 'lagged') this.options.onSync()
        this.options.onEvent(event)
        return
      }
      default:
        return
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== null) return
    const delay = this.retryDelay(this.attempt)
    this.attempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.connect()
    }, delay)
  }
}
