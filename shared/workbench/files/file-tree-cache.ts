import type { FileEntry } from '@shared/client/types/files'
import { EMPTY_SELECTION, type SelectionState } from './tree-selection'

/**
 * Bounded per-worktree cache for the Files tree.
 *
 * Directory listings, selection and scroll offset survive switching between
 * worktrees and closing/reopening the inspector, so returning to a worktree
 * paints immediately instead of replaying its listings. Entries are marked
 * stale by watcher batches, mutations and rescans, and expire after a short
 * TTL so a worktree that was not watched while away is revalidated.
 */

export interface FileTreeListingPage {
  loaded: number
  total?: number
  truncated: boolean
  revision?: string
}

export interface CachedDirectory {
  entries: FileEntry[]
  page?: FileTreeListingPage
  storedAt: number
}

export interface WorktreeIdentityLike {
  hostId: string
  repoId: string
  worktreeId: string
}

const MAX_WORKTREES = 8
const MAX_DIRECTORIES_PER_WORKTREE = 160
const CACHE_EPOCH_KEY = 'icode.web.files.cacheEpoch'

export const FILE_TREE_CACHE_TTL_MS = 30_000

interface WorktreeCache {
  optionKey: string
  directories: Map<string, CachedDirectory>
  selection: SelectionState
  scrollTop: number
  touchedAt: number
}

const caches = new Map<string, WorktreeCache>()
let cacheEpoch: string | null = null
let cacheEpochReady = false

function makeEpoch(): string {
  return `${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * The in-memory cache lives for one document. A token in localStorage lets an
 * explicit storage reset (tests, profile reset) drop it as well, while normal
 * remounts and worktree switches keep it intact.
 */
function syncEpoch(): void {
  if (typeof window === 'undefined') return
  let stored: string | null = null
  try {
    stored = window.localStorage.getItem(CACHE_EPOCH_KEY)
  } catch {
    return
  }
  if (!cacheEpochReady) {
    cacheEpochReady = true
    if (stored !== null && stored !== '') {
      cacheEpoch = stored
      return
    }
    cacheEpoch = makeEpoch()
    try {
      window.localStorage.setItem(CACHE_EPOCH_KEY, cacheEpoch)
    } catch {
      // Storage can be unavailable; the in-memory cache still works.
    }
    return
  }
  if (stored === cacheEpoch) return
  caches.clear()
  cacheEpoch = makeEpoch()
  try {
    window.localStorage.setItem(CACHE_EPOCH_KEY, cacheEpoch)
  } catch {
    // Ignore storage failures.
  }
}

function cacheKey(identity: WorktreeIdentityLike): string {
  return `${identity.hostId}\u0000${identity.repoId}\u0000${identity.worktreeId}`
}

function touchWorktree(key: string, cache: WorktreeCache): void {
  cache.touchedAt = Date.now()
  caches.delete(key)
  caches.set(key, cache)
  while (caches.size > MAX_WORKTREES) {
    const oldest = caches.keys().next().value
    if (oldest === undefined || oldest === key) break
    caches.delete(oldest)
  }
}

function ensureCache(identity: WorktreeIdentityLike, optionKey: string): WorktreeCache {
  syncEpoch()
  const key = cacheKey(identity)
  let cache = caches.get(key)
  if (cache === undefined) {
    cache = {
      optionKey,
      directories: new Map(),
      selection: EMPTY_SELECTION,
      scrollTop: 0,
      touchedAt: Date.now(),
    }
    caches.set(key, cache)
  } else if (cache.optionKey !== optionKey) {
    // Visibility/sort options change the listing itself; keep selection and
    // scroll but drop directory snapshots so they are refetched.
    cache.optionKey = optionKey
    cache.directories.clear()
  }
  touchWorktree(key, cache)
  return cache
}

function peekCache(identity: WorktreeIdentityLike, optionKey: string): WorktreeCache | null {
  syncEpoch()
  const cache = caches.get(cacheKey(identity))
  if (cache === undefined) return null
  if (cache.optionKey !== optionKey) return null
  return cache
}

function cloneListingPage(page: FileTreeListingPage): FileTreeListingPage {
  return { ...page }
}

export function cachedDirectory(
  identity: WorktreeIdentityLike,
  optionKey: string,
  path: string,
): CachedDirectory | undefined {
  const cache = peekCache(identity, optionKey)
  if (cache === null) return undefined
  const directory = cache.directories.get(path)
  if (directory === undefined) return undefined
  // Refresh LRU order for directories without changing worktree order.
  cache.directories.delete(path)
  cache.directories.set(path, directory)
  return directory
}

export function isCachedDirectoryFresh(
  directory: CachedDirectory | undefined,
  now = Date.now(),
): boolean {
  return directory !== undefined && now - directory.storedAt < FILE_TREE_CACHE_TTL_MS
}

/** Entries for one worktree under the current listing options. Only fresh entries are usable as-is. */
export function listCachedDirectories(
  identity: WorktreeIdentityLike,
  optionKey: string,
): Array<[string, CachedDirectory]> {
  const cache = peekCache(identity, optionKey)
  if (cache === null) return []
  return [...cache.directories.entries()]
}

export function storeCachedDirectory(
  identity: WorktreeIdentityLike,
  optionKey: string,
  path: string,
  entries: readonly FileEntry[],
  page?: FileTreeListingPage,
  storedAt = Date.now(),
): void {
  const cache = ensureCache(identity, optionKey)
  cache.directories.delete(path)
  cache.directories.set(path, {
    entries: [...entries],
    ...(page !== undefined ? { page: cloneListingPage(page) } : {}),
    storedAt,
  })
  while (cache.directories.size > MAX_DIRECTORIES_PER_WORKTREE) {
    const oldest = cache.directories.keys().next().value
    if (oldest === undefined || oldest === path) break
    cache.directories.delete(oldest)
  }
}

export function updateCachedDirectoryPage(
  identity: WorktreeIdentityLike,
  optionKey: string,
  path: string,
  entries: readonly FileEntry[],
  page: FileTreeListingPage,
): void {
  const cache = ensureCache(identity, optionKey)
  cache.directories.delete(path)
  cache.directories.set(path, {
    entries: [...entries],
    page: cloneListingPage(page),
    storedAt: Date.now(),
  })
}

export function removeCachedDirectory(
  identity: WorktreeIdentityLike,
  path: string,
): void {
  caches.get(cacheKey(identity))?.directories.delete(path)
}

export function removeCachedDirectoryTree(
  identity: WorktreeIdentityLike,
  path: string,
): void {
  const cache = caches.get(cacheKey(identity))
  if (cache === undefined) return
  if (path === '') {
    cache.directories.clear()
    return
  }
  const prefix = `${path}/`
  for (const key of [...cache.directories.keys()]) {
    if (key === path || key.startsWith(prefix)) cache.directories.delete(key)
  }
}

/** Mark loaded directories stale without discarding their snapshots. */
export function invalidateCachedDirectories(
  identity: WorktreeIdentityLike,
  paths: readonly string[],
): void {
  const cache = caches.get(cacheKey(identity))
  if (cache === undefined) return
  for (const path of paths) {
    const directory = cache.directories.get(path)
    if (directory !== undefined) cache.directories.set(path, { ...directory, storedAt: 0 })
  }
}

/** Mark every cached directory for a worktree stale (watch rescan, mutation, reconnect). */
export function invalidateWorktreeCache(identity: WorktreeIdentityLike): void {
  const cache = caches.get(cacheKey(identity))
  if (cache === undefined) return
  for (const [path, directory] of cache.directories) {
    cache.directories.set(path, { ...directory, storedAt: 0 })
  }
}

export function readCachedSelection(
  identity: WorktreeIdentityLike,
  optionKey: string,
): SelectionState {
  const cache = peekCache(identity, optionKey)
  if (cache === null) return EMPTY_SELECTION
  return {
    selected: new Set(cache.selection.selected),
    anchor: cache.selection.anchor,
    focused: cache.selection.focused,
  }
}

export function writeCachedSelection(
  identity: WorktreeIdentityLike,
  optionKey: string,
  selection: SelectionState,
): void {
  const cache = ensureCache(identity, optionKey)
  cache.selection = {
    selected: new Set(selection.selected),
    anchor: selection.anchor,
    focused: selection.focused,
  }
}

export function readCachedScroll(identity: WorktreeIdentityLike, optionKey: string): number {
  return peekCache(identity, optionKey)?.scrollTop ?? 0
}

export function writeCachedScroll(
  identity: WorktreeIdentityLike,
  optionKey: string,
  scrollTop: number,
): void {
  if (!Number.isFinite(scrollTop)) return
  const cache = ensureCache(identity, optionKey)
  cache.scrollTop = Math.max(0, Math.round(scrollTop))
}

/** Clears all cached worktrees (tests and explicit reset). */
export function resetFileTreeCacheForTests(): void {
  caches.clear()
  cacheEpochReady = false
  cacheEpoch = null
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(CACHE_EPOCH_KEY)
    } catch {
      // Ignore storage failures.
    }
  }
}
