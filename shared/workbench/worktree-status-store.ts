import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { gitStatus } from '@shared/client/api/git'
import type { GitStatus } from '@shared/client/types/git'

export interface WorktreeStatusIdentity {
  hostId: string
  worktreeId: string
}

export interface WorktreeStatusSnapshot {
  status: GitStatus | null
  /** True when the cached status was fetched with numstat statistics. */
  hasStats: boolean
  loading: boolean
  error: string | null
  /** Local timestamp millis when status was last fetched successfully. */
  updatedAt: number
}

export interface EnsureWorktreeStatusOptions {
  includeStats?: boolean
  force?: boolean
}

export interface InvalidateWorktreeStatusOptions {
  immediate?: boolean
}

export interface WorktreeStatusStoreOptions {
  fetchStatus?: (
    hostId: string,
    worktreeId: string,
    includeStats: boolean,
    signal?: AbortSignal,
  ) => Promise<GitStatus>
  now?: () => number
  debounceMs?: number
  minIntervalMs?: number
  ttlMs?: number
}

interface InFlightRequest {
  includeStats: boolean
  controller: AbortController
  promise: Promise<GitStatus>
}

interface StatusEntry {
  identity: WorktreeStatusIdentity
  snapshot: WorktreeStatusSnapshot
  listeners: Set<() => void>
  subscriberStats: Map<symbol, boolean>
  stale: boolean
  invalidationSeq: number
  inFlight: InFlightRequest | null
  timer: ReturnType<typeof setTimeout> | null
  lastRequestAt: number
}

const INITIAL_SNAPSHOT: WorktreeStatusSnapshot = {
  status: null,
  hasStats: false,
  loading: false,
  error: null,
  updatedAt: 0,
}

function statusKey(identity: WorktreeStatusIdentity): string {
  return `${identity.hostId}\u0000${identity.worktreeId}`
}

function errorText(cause: unknown): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  return 'Unable to read Git status.'
}

function isAbort(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null &&
    (cause as { name?: string }).name === 'AbortError'
}

/**
 * Shared Git status cache for one worktree. Files decorations and the Changes
 * panel read the same snapshot, so one file change never triggers multiple
 * full `git status` calls. Watch bursts are coalesced and subscribers decide
 * whether stats are needed.
 */
export class WorktreeStatusStore {
  private readonly entries = new Map<string, StatusEntry>()
  private readonly fetchStatus: (
    hostId: string,
    worktreeId: string,
    includeStats: boolean,
    signal: AbortSignal,
  ) => Promise<GitStatus>
  private readonly now: () => number
  private readonly debounceMs: number
  private readonly minIntervalMs: number
  private readonly ttlMs: number

  constructor(options: WorktreeStatusStoreOptions = {}) {
    const fetchStatus = options.fetchStatus ??
      ((hostId, worktreeId, includeStats, signal) =>
        gitStatus(hostId, worktreeId, includeStats, signal))
    this.fetchStatus = (hostId, worktreeId, includeStats, signal) =>
      fetchStatus(hostId, worktreeId, includeStats, signal)
    this.now = options.now ?? Date.now
    this.debounceMs = options.debounceMs ?? 180
    this.minIntervalMs = options.minIntervalMs ?? 500
    this.ttlMs = options.ttlMs ?? 2000
  }

  subscribe(
    identity: WorktreeStatusIdentity,
    listener: () => void,
    options: { includeStats?: boolean } = {},
  ): () => void {
    const entry = this.ensureEntry(identity)
    const token = Symbol('status-subscriber')
    entry.listeners.add(listener)
    entry.subscriberStats.set(token, options.includeStats === true)
    return () => {
      if (!entry.listeners.delete(listener)) return
      entry.subscriberStats.delete(token)
      if (entry.listeners.size === 0) {
        this.clearTimer(entry)
        if (entry.inFlight !== null) {
          entry.inFlight.controller.abort()
          entry.inFlight = null
          if (entry.snapshot.loading) {
            entry.snapshot = { ...entry.snapshot, loading: false }
          }
        }
      }
    }
  }

  getSnapshot(identity: WorktreeStatusIdentity): WorktreeStatusSnapshot {
    return this.ensureEntry(identity).snapshot
  }

  /** Fetch status unless a sufficiently fresh, matching snapshot exists. */
  ensure(
    identity: WorktreeStatusIdentity,
    options: EnsureWorktreeStatusOptions = {},
  ): Promise<GitStatus> {
    const entry = this.ensureEntry(identity)
    const includeStats = options.includeStats === true
    const force = options.force === true
    const fresh = entry.snapshot.status !== null && !entry.stale &&
      (!includeStats || entry.snapshot.hasStats) &&
      this.now() - entry.snapshot.updatedAt < this.ttlMs
    if (!force && fresh && entry.snapshot.status !== null) {
      return Promise.resolve(entry.snapshot.status)
    }
    if (entry.inFlight !== null) {
      const flight = entry.inFlight
      if (force) {
        return flight.promise.catch(() => undefined).then(() => this.ensure(identity, {
          includeStats, force: true,
        }))
      }
      if (flight.includeStats >= includeStats) {
        return flight.promise.then((status) => {
          if (entry.stale) {
            return this.ensure(identity, { includeStats, force: false })
          }
          return status
        })
      }
      return flight.promise.catch(() => undefined).then(() =>
        this.ensure(identity, { includeStats, force: false }))
    }
    return this.startFetch(entry, includeStats)
  }

  /** Mark status stale after file changes. Refreshes only when observed. */
  invalidate(
    identity: WorktreeStatusIdentity,
    options: InvalidateWorktreeStatusOptions = {},
  ): void {
    const entry = this.entries.get(statusKey(identity))
    if (entry === undefined) return
    entry.stale = true
    entry.invalidationSeq += 1
    if (entry.listeners.size === 0) {
      this.clearTimer(entry)
      return
    }
    this.clearTimer(entry)
    const now = this.now()
    const delay = options.immediate === true
      ? 0
      : Math.max(this.debounceMs, entry.lastRequestAt + this.minIntervalMs - now)
    entry.timer = setTimeout(() => {
      entry.timer = null
      if (entry.listeners.size === 0 || !entry.stale) return
      void this.ensure(identity, {
        includeStats: this.desiredStats(entry),
        force: true,
      }).catch(() => undefined)
    }, Math.max(0, delay))
  }

  /** Force a fresh read (manual Refresh or after SCM mutations). */
  refresh(
    identity: WorktreeStatusIdentity,
    options: { includeStats?: boolean } = {},
  ): Promise<GitStatus> {
    const entry = this.ensureEntry(identity)
    this.clearTimer(entry)
    return this.ensure(identity, { includeStats: options.includeStats === true, force: true })
  }

  /** Stop timers and in-flight requests; clears cached snapshots (tests). */
  dispose(): void {
    for (const entry of this.entries.values()) {
      this.clearTimer(entry)
      entry.inFlight?.controller.abort()
      entry.inFlight = null
      entry.listeners.clear()
      entry.subscriberStats.clear()
    }
    this.entries.clear()
  }

  private ensureEntry(identity: WorktreeStatusIdentity): StatusEntry {
    const key = statusKey(identity)
    let entry = this.entries.get(key)
    if (entry === undefined) {
      entry = {
        identity: { hostId: identity.hostId, worktreeId: identity.worktreeId },
        snapshot: INITIAL_SNAPSHOT,
        listeners: new Set(),
        subscriberStats: new Map(),
        stale: false,
        invalidationSeq: 0,
        inFlight: null,
        timer: null,
        lastRequestAt: 0,
      }
      this.entries.set(key, entry)
    }
    return entry
  }

  private startFetch(entry: StatusEntry, includeStats: boolean): Promise<GitStatus> {
    const controller = new AbortController()
    const seqAtStart = entry.invalidationSeq
    const { hostId, worktreeId } = entry.identity
    entry.lastRequestAt = this.now()
    entry.snapshot = { ...entry.snapshot, loading: true }
    this.notify(entry)
    let promise: Promise<GitStatus>
    promise = this.fetchStatus(hostId, worktreeId, includeStats, controller.signal)
      .then((status) => {
        if (entry.inFlight?.promise !== promise) return status
        if (seqAtStart === entry.invalidationSeq) entry.stale = false
        entry.snapshot = {
          status,
          hasStats: includeStats,
          loading: false,
          error: null,
          updatedAt: this.now(),
        }
        this.notify(entry)
        return status
      }, (cause: unknown) => {
        if (isAbort(cause) || controller.signal.aborted) throw cause
        if (entry.inFlight?.promise === promise) {
          entry.snapshot = { ...entry.snapshot, loading: false, error: errorText(cause) }
          this.notify(entry)
        }
        throw cause
      })
      .finally(() => {
        if (entry.inFlight?.promise === promise) entry.inFlight = null
      })
    entry.inFlight = { includeStats, controller, promise }
    return promise
  }

  private desiredStats(entry: StatusEntry): boolean {
    for (const value of entry.subscriberStats.values()) {
      if (value) return true
    }
    return false
  }

  private clearTimer(entry: StatusEntry): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  private notify(entry: StatusEntry): void {
    for (const listener of [...entry.listeners]) listener()
  }
}

let defaultStore: WorktreeStatusStore | null = null

export function getWorktreeStatusStore(): WorktreeStatusStore {
  if (defaultStore === null) defaultStore = new WorktreeStatusStore()
  return defaultStore
}

/** Clears the shared cache and timers (used by tests). */
export function resetWorktreeStatusStore(): void {
  defaultStore?.dispose()
  defaultStore = null
}

export function useWorktreeStatus(
  identity: WorktreeStatusIdentity,
  options: { includeStats?: boolean; enabled?: boolean; refreshOnMount?: boolean } = {},
): WorktreeStatusSnapshot {
  const store = getWorktreeStatusStore()
  const includeStats = options.includeStats === true
  const enabled = options.enabled !== false
  const refreshOnMount = options.refreshOnMount === true
  const { hostId, worktreeId } = identity
  const subscribe = useCallback((listener: () => void) => {
    if (!enabled) return () => undefined
    return store.subscribe({ hostId, worktreeId }, listener, { includeStats })
  }, [store, hostId, worktreeId, includeStats, enabled])
  const getSnapshot = useCallback(
    () => store.getSnapshot({ hostId, worktreeId }),
    [store, hostId, worktreeId],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    if (!enabled) return
    const identity = { hostId, worktreeId }
    // Status is best-effort here; explicit callers await their own reads.
    const current = store.getSnapshot(identity)
    if (refreshOnMount && current.status !== null) {
      void store.refresh(identity, { includeStats }).catch(() => undefined)
      return
    }
    void store.ensure(identity, { includeStats }).catch(() => undefined)
  }, [store, hostId, worktreeId, includeStats, enabled, refreshOnMount])
  return snapshot
}
