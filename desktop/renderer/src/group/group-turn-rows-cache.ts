import { useEffect, useRef, useState } from 'react'

import { getBotGroupTurnRows } from '@shared/client/api/groups'
import type { BotGroupFrozenTurn } from '@shared/client/types/group'

export type GroupTurnRowsStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface GroupTurnRowsState {
  status: GroupTurnRowsStatus
  frozen: BotGroupFrozenTurn | null
  error?: string
}

type LoadRows = (
  groupId: string,
  turnId: string,
  signal: AbortSignal,
) => Promise<BotGroupFrozenTurn | null>

interface CacheEntry {
  key: string
  groupId: string
  turnId: string
  status: GroupTurnRowsStatus
  frozen: BotGroupFrozenTurn | null
  error?: string
  subscribers: number
  listeners: Set<(state: GroupTurnRowsState) => void>
  controller: AbortController | null
  queued: boolean
}

export interface GroupTurnRowsCacheOptions {
  maxEntries?: number
  maxConcurrent?: number
  load?: LoadRows
}

const IDLE_STATE: GroupTurnRowsState = { status: 'idle', frozen: null }

function cacheKey(groupId: string, turnId: string): string {
  return `${groupId}:${turnId}`
}

/**
 * Lazy LRU cache for per-turn frozen rows. Rows are requested only while a
 * visible turn subscribes; requests are bounded by a concurrency limit and
 * cancelled when the last subscriber leaves before completion.
 */
export class GroupTurnRowsCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly queue: CacheEntry[] = []
  private active = 0
  private readonly maxEntries: number
  private readonly maxConcurrent: number
  private readonly load: LoadRows

  constructor(options: GroupTurnRowsCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 64)
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 4)
    this.load = options.load ?? (async (groupId, turnId, signal) => {
      const result = await getBotGroupTurnRows(groupId, turnId, signal)
      return result.frozen
    })
  }

  peek(groupId: string, turnId: string): GroupTurnRowsState {
    const entry = this.entries.get(cacheKey(groupId, turnId))
    return entry === undefined ? IDLE_STATE : snapshot(entry)
  }

  acquire(
    groupId: string,
    turnId: string,
    listener: (state: GroupTurnRowsState) => void,
  ): () => void {
    const key = cacheKey(groupId, turnId)
    let entry = this.entries.get(key)
    if (entry === undefined) {
      entry = {
        key, groupId, turnId, status: 'idle', frozen: null,
        subscribers: 0, listeners: new Set(), controller: null, queued: false,
      }
      this.entries.set(key, entry)
    } else {
      this.touch(entry)
    }
    entry.listeners.add(listener)
    entry.subscribers += 1
    listener(snapshot(entry))
    if (entry.status === 'idle' || entry.status === 'error') {
      entry.status = 'loading'
      entry.error = undefined
      entry.queued = true
      this.queue.push(entry)
      this.emit(entry)
      this.pump()
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.entries.get(key)
      if (current === undefined) return
      current.listeners.delete(listener)
      current.subscribers = Math.max(0, current.subscribers - 1)
      if (current.subscribers === 0 && current.status === 'loading') {
        current.controller?.abort()
        current.controller = null
        if (current.queued) {
          current.queued = false
          const index = this.queue.indexOf(current)
          if (index >= 0) this.queue.splice(index, 1)
        }
        current.status = 'idle'
      }
      this.evict()
    }
  }

  private pump(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry === undefined) break
      entry.queued = false
      if (entry.status !== 'loading' || entry.subscribers === 0) continue
      const controller = new AbortController()
      entry.controller = controller
      this.active += 1
      void this.load(entry.groupId, entry.turnId, controller.signal)
        .then((frozen) => {
          this.active -= 1
          if (entry.controller === controller) entry.controller = null
          if (controller.signal.aborted) {
            // The slot is free again even though this request was cancelled;
            // keep queued turns moving instead of stranding them in loading.
            this.pump()
            return
          }
          entry.status = 'ready'
          entry.frozen = frozen
          entry.error = undefined
          this.touch(entry)
          this.emit(entry)
          this.evict()
          this.pump()
        })
        .catch((cause: unknown) => {
          this.active -= 1
          if (entry.controller === controller) entry.controller = null
          if (controller.signal.aborted) {
            this.pump()
            return
          }
          entry.status = 'error'
          entry.frozen = null
          entry.error = cause instanceof Error ? cause.message : String(cause)
          this.emit(entry)
          this.evict()
          this.pump()
        })
    }
  }

  private touch(entry: CacheEntry): void {
    this.entries.delete(entry.key)
    this.entries.set(entry.key, entry)
  }

  private emit(entry: CacheEntry): void {
    const state = snapshot(entry)
    for (const listener of [...entry.listeners]) listener(state)
  }

  private evict(): void {
    if (this.entries.size <= this.maxEntries) return
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) break
      if (entry.subscribers > 0 || entry.status === 'loading') continue
      this.entries.delete(key)
    }
  }
}

function snapshot(entry: CacheEntry): GroupTurnRowsState {
  return {
    status: entry.status,
    frozen: entry.frozen,
    ...(entry.error === undefined ? {} : { error: entry.error }),
  }
}

export function useGroupTurnRows(
  cache: GroupTurnRowsCache,
  groupId: string,
  turnId: string,
  enabled: boolean,
): GroupTurnRowsState {
  const [state, setState] = useState<GroupTurnRowsState>(() => cache.peek(groupId, turnId))
  const cacheRef = useRef(cache)
  cacheRef.current = cache
  useEffect(() => {
    if (!enabled) {
      setState(cacheRef.current.peek(groupId, turnId))
      return
    }
    return cacheRef.current.acquire(groupId, turnId, setState)
  }, [enabled, groupId, turnId])
  return state
}
