import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  applyWorkbenchLayoutOps,
  getWorkbenchLayout,
  seedWorkbenchLayout,
  workbenchLayoutConflict,
} from '@shared/client/api/workbench-layout'
import type {
  WorkbenchLayoutDocument,
  WorkbenchLayoutOp,
  WorkbenchLayoutResponse,
} from '@shared/client/types/workbench-layout'
import {
  BOT_FOLDERS_STORAGE_KEY,
  backupInvalidLayout,
  emptyLayout,
  normalizeFolderName,
  parseStoredLayout,
  readStoredLayout,
  writeStoredLayout,
  type BotFolderLayout,
} from './bot-folders'
import {
  BOT_FOLDERS_PENDING_STORAGE_PREFIX,
  applyLayoutOpLocally,
  foldedByFolderId,
  mergeServerLayout,
  needsUnplacedMaterialization,
  parsePendingLayoutOp,
  pendingLayoutOpStorageKey,
  remapFolderId,
  remapOpFolderId,
  serializePendingLayoutOp,
  toServerLayout,
  unplacedKnownKeys,
  type PersistedPendingLayoutOp,
} from './bot-folder-ops'

export interface BotFolderUpdateOptions {
  /** Authoritative server op corresponding to this local mutation. */
  op?: WorkbenchLayoutOp
  /** Client placeholder folder id when creating a folder. */
  tempFolderId?: string
}

export interface BotFoldersStore {
  layout: BotFolderLayout
  update: (updater: (current: BotFolderLayout) => BotFolderLayout, options?: BotFolderUpdateOptions) => void
  /** i18n source key for the inline sync error; translate before rendering. */
  syncError: string | null
  dismissSyncError: () => void
  retrySync: () => void
}

export const SYNC_ERROR_KEYS = {
  conflict: 'The sidebar layout changed elsewhere. Your latest change could not be saved.',
  rejected: 'The sidebar layout change was rejected.',
  generic: 'The sidebar layout could not be updated.',
} as const

type SyncFailureKind = keyof typeof SYNC_ERROR_KEYS

interface PendingLayoutOp {
  opId: string
  op: WorkbenchLayoutOp
  tempFolderId?: string
  order: number
}

type SendOutcome =
  | { status: 'success'; response: WorkbenchLayoutResponse; beforeServer: BotFolderLayout }
  | { status: 'failed'; kind: SyncFailureKind; current?: WorkbenchLayoutResponse }
  | { status: 'offline' }
  | { status: 'unsupported' }

const POLL_MS = 4_000

function initialLayout(): BotFolderLayout {
  if (typeof window === 'undefined') return emptyLayout()
  return readStoredLayout(window.localStorage)
}

function newOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `op_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
  }
  return `op_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function comparePendingOps(a: PendingLayoutOp, b: PendingLayoutOp): number {
  return a.order - b.order || a.opId.localeCompare(b.opId)
}

function toPendingOp(persisted: PersistedPendingLayoutOp): PendingLayoutOp {
  return {
    opId: persisted.opId,
    op: persisted.op,
    ...(persisted.tempFolderId !== undefined ? { tempFolderId: persisted.tempFolderId } : {}),
    order: persisted.order,
  }
}

function readPersistedPendingOps(): PendingLayoutOp[] {
  if (typeof window === 'undefined') return []
  try {
    const storage = window.localStorage
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null && key.startsWith(BOT_FOLDERS_PENDING_STORAGE_PREFIX)) keys.push(key)
    }
    const entries: PendingLayoutOp[] = []
    for (const key of keys) {
      const parsed = parsePendingLayoutOp(storage.getItem(key))
      if (parsed === null || pendingLayoutOpStorageKey(parsed.opId) !== key) {
        try {
          storage.removeItem(key)
        } catch {
          // Ignore corrupt data that cannot be cleaned up.
        }
        continue
      }
      entries.push(toPendingOp(parsed))
    }
    entries.sort(comparePendingOps)
    return entries
  } catch {
    return []
  }
}

function writePersistedPendingOp(entry: PendingLayoutOp): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      pendingLayoutOpStorageKey(entry.opId),
      serializePendingLayoutOp(entry),
    )
  } catch {
    // Storage is unavailable; the in-memory queue still retries.
  }
}

function removePersistedPendingOp(opId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(pendingLayoutOpStorageKey(opId))
  } catch {
    // Storage is unavailable; nothing else to clean.
  }
}

function isUnsupportedStatus(error: ApiError): boolean {
  return error.status === 404 || error.status === 405 || error.status === 501
}

function looksLikeOfflineError(error: unknown): boolean {
  if (typeof TypeError !== 'undefined' && error instanceof TypeError) return true
  if (error instanceof Error) {
    return /offline|network|fetch|timed? out|timeout|aborted|connection/i.test(error.message)
  }
  return false
}

function docToLayout(document: WorkbenchLayoutDocument): BotFolderLayout {
  return mergeServerLayout(document, new Map()) ?? emptyLayout()
}

function findCreatedFolder(
  before: BotFolderLayout,
  response: WorkbenchLayoutResponse,
  name: string,
  tempFolderId: string,
): string | null {
  const beforeIds = new Set(before.folders.map((folder) => folder.id))
  const fresh = response.layout.folders.filter((folder) => !beforeIds.has(folder.id))
  const wanted = normalizeFolderName(name)
  if (fresh.length > 0) {
    const named = fresh.find((folder) => normalizeFolderName(folder.name) === wanted)
    return (named ?? fresh[0])?.id ?? null
  }
  // The create response may have been lost and replayed after a refresh, so
  // the server folder can already be present under its real id.
  const existing = response.layout.folders.find((folder) => (
    folder.id !== tempFolderId && normalizeFolderName(folder.name) === wanted
  ))
  return existing?.id ?? null
}

/**
 * Bots sidebar layout backed by the owner-scoped server layout with a
 * localStorage cache. Local UI updates stay optimistic; non-folded mutations
 * are mapped to authoritative server ops by the caller, persisted per-op in
 * localStorage, and flushed in order. `folded` stays per-client in
 * localStorage and is never sent to the server.
 */
export function useBotFolders(knownKeys: readonly string[] = []): BotFoldersStore {
  const [layout, setLayout] = useState<BotFolderLayout>(initialLayout)
  const [syncError, setSyncError] = useState<string | null>(null)
  const layoutRef = useRef(layout)
  const foldedRef = useRef(foldedByFolderId(layout))
  const knownKeysRef = useRef(knownKeys)
  knownKeysRef.current = knownKeys
  const serverLayoutRef = useRef<BotFolderLayout>(emptyLayout())
  const revisionRef = useRef(0)
  const syncedRef = useRef(false)
  const pendingRef = useRef<PendingLayoutOp[]>([])
  const pendingLoadedRef = useRef(false)
  const orderRef = useRef(0)
  if (!pendingLoadedRef.current) {
    pendingLoadedRef.current = true
    const loaded = readPersistedPendingOps()
    pendingRef.current = loaded
    orderRef.current = loaded.reduce((max, entry) => Math.max(max, entry.order), 0)
  }
  const inFlightRef = useRef(false)
  const inFlightOpIdRef = useRef<string | null>(null)
  const unsupportedRef = useRef(false)
  const disposedRef = useRef(false)
  const stateEpochRef = useRef(0)
  const syncRequestSeqRef = useRef(0)
  const initialSyncLockRef = useRef(false)
  const initialSyncRerunRef = useRef(false)

  const applyLocal = useCallback((next: BotFolderLayout, writeCache = true): void => {
    layoutRef.current = next
    foldedRef.current = foldedByFolderId(next)
    if (writeCache && typeof window !== 'undefined') {
      writeStoredLayout(window.localStorage, next)
    }
    setLayout(next)
  }, [])

  const nextOrder = useCallback((): number => {
    const next = Math.max(orderRef.current + 1, Date.now())
    orderRef.current = next
    return next
  }, [])

  const clearPendingQueue = useCallback((): void => {
    for (const entry of pendingRef.current) removePersistedPendingOp(entry.opId)
    pendingRef.current = []
  }, [])

  const dropPendingOps = useCallback((opIds: ReadonlySet<string>): void => {
    if (opIds.size === 0) return
    pendingRef.current = pendingRef.current.filter((entry) => {
      if (!opIds.has(entry.opId)) return true
      removePersistedPendingOp(entry.opId)
      return false
    })
  }, [])

  const markUnsupported = useCallback((): void => {
    unsupportedRef.current = true
    clearPendingQueue()
    stateEpochRef.current += 1
  }, [clearPendingQueue])

  const sendHead = useCallback(async (head: PendingLayoutOp): Promise<SendOutcome> => {
    let conflictRetries = 0
    for (;;) {
      const ops: WorkbenchLayoutOp[] = []
      if (needsUnplacedMaterialization(head.op)) {
        const missing = unplacedKnownKeys(serverLayoutRef.current, knownKeysRef.current)
        for (let index = 0; index < missing.length; index += 1) {
          ops.push({
            type: 'move_key',
            opId: `${head.opId}:pre:${index}`,
            key: missing[index]!,
            target: { kind: 'root' },
            placement: { kind: 'last' },
          })
        }
      }
      ops.push({ ...head.op, opId: head.opId })
      const beforeServer = serverLayoutRef.current
      try {
        const response = await applyWorkbenchLayoutOps(ops.length === 1
          ? { baseRevision: revisionRef.current, op: ops[0]! }
          : { baseRevision: revisionRef.current, ops })
        return { status: 'success', response, beforeServer }
      } catch (error) {
        if (disposedRef.current) return { status: 'offline' }
        const conflict = workbenchLayoutConflict(error)
        if (conflict !== null) {
          revisionRef.current = conflict.revision
          serverLayoutRef.current = docToLayout(conflict.layout)
          stateEpochRef.current += 1
          if (conflictRetries === 0) {
            conflictRetries += 1
            continue
          }
          return { status: 'failed', kind: 'conflict', current: conflict }
        }
        if (error instanceof ApiError) {
          if (isUnsupportedStatus(error)) return { status: 'unsupported' }
          if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
            return {
              status: 'failed',
              kind: 'rejected',
              current: {
                layout: toServerLayout(serverLayoutRef.current),
                revision: revisionRef.current,
              },
            }
          }
          return { status: 'offline' }
        }
        if (looksLikeOfflineError(error)) return { status: 'offline' }
        return {
          status: 'failed',
          kind: 'generic',
          current: {
            layout: toServerLayout(serverLayoutRef.current),
            revision: revisionRef.current,
          },
        }
      }
    }
  }, [])

  const flush = useCallback(async (): Promise<void> => {
    if (inFlightRef.current || disposedRef.current || unsupportedRef.current || !syncedRef.current) return
    inFlightRef.current = true
    try {
      while (pendingRef.current.length > 0 && !disposedRef.current) {
        if (unsupportedRef.current) break
        const head = pendingRef.current[0]!
        inFlightOpIdRef.current = head.opId
        const outcome = await sendHead(head)
        inFlightOpIdRef.current = null
        if (disposedRef.current) return
        if (outcome.status === 'offline') break
        if (outcome.status === 'unsupported') {
          unsupportedRef.current = true
          clearPendingQueue()
          stateEpochRef.current += 1
          break
        }
        if (outcome.status === 'failed') {
          const current = outcome.current ?? {
            layout: toServerLayout(serverLayoutRef.current),
            revision: revisionRef.current,
          }
          revisionRef.current = current.revision
          serverLayoutRef.current = docToLayout(current.layout)
          syncedRef.current = true
          stateEpochRef.current += 1
          clearPendingQueue()
          setSyncError(SYNC_ERROR_KEYS[outcome.kind])
          const merged = mergeServerLayout(current.layout, foldedRef.current)
          if (merged !== null) applyLocal(merged)
          break
        }
        const index = pendingRef.current.findIndex((entry) => entry.opId === head.opId)
        if (index !== -1) pendingRef.current.splice(index, 1)
        removePersistedPendingOp(head.opId)
        const { response, beforeServer } = outcome
        revisionRef.current = response.revision
        serverLayoutRef.current = docToLayout(response.layout)
        syncedRef.current = true
        stateEpochRef.current += 1
        if (head.op.type === 'create_folder' && head.tempFolderId !== undefined) {
          const created = findCreatedFolder(beforeServer, response, head.op.name, head.tempFolderId)
          if (created !== null && created !== head.tempFolderId) {
            const tempId = head.tempFolderId
            applyLocal(remapFolderId(layoutRef.current, tempId, created))
            pendingRef.current = pendingRef.current.map((entry) => {
              const remapped = remapOpFolderId(entry.op, tempId, created)
              if (remapped === entry.op) return entry
              const nextEntry = { ...entry, op: remapped }
              writePersistedPendingOp(nextEntry)
              return nextEntry
            })
          }
        }
        if (pendingRef.current.length === 0) {
          const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
          if (merged !== null) applyLocal(merged)
        }
      }
    } finally {
      inFlightOpIdRef.current = null
      inFlightRef.current = false
    }
  }, [applyLocal, clearPendingQueue, sendHead])

  const runInitialSync = useCallback(async (): Promise<void> => {
    if (disposedRef.current || unsupportedRef.current) return
    const epoch = stateEpochRef.current
    let response: WorkbenchLayoutResponse
    try {
      response = await getWorkbenchLayout()
    } catch (error) {
      if (disposedRef.current) return
      if (error instanceof ApiError && isUnsupportedStatus(error)) markUnsupported()
      return
    }
    if (disposedRef.current || unsupportedRef.current) return
    if (stateEpochRef.current !== epoch) return

    if (response.revision === 0) {
      const localSnapshot = layoutRef.current
      const hasContent = localSnapshot.folders.length > 0 || localSnapshot.root.length > 0
      if (hasContent) {
        const seededOpIds = new Set(pendingRef.current.map((entry) => entry.opId))
        try {
          const seeded = await seedWorkbenchLayout(toServerLayout(localSnapshot))
          if (disposedRef.current) return
          revisionRef.current = seeded.revision
          serverLayoutRef.current = docToLayout(seeded.layout)
          syncedRef.current = true
          stateEpochRef.current += 1
          initialSyncRerunRef.current = false
          dropPendingOps(seededOpIds)
          if (pendingRef.current.length > 0) {
            void flush()
          } else {
            const merged = mergeServerLayout(seeded.layout, foldedRef.current)
            if (merged !== null) applyLocal(merged)
          }
          return
        } catch (error) {
          if (disposedRef.current) return
          if (error instanceof ApiError && isUnsupportedStatus(error)) {
            markUnsupported()
            return
          }
          const conflict = workbenchLayoutConflict(error)
          if (conflict !== null) {
            revisionRef.current = conflict.revision
            serverLayoutRef.current = docToLayout(conflict.layout)
            syncedRef.current = true
            stateEpochRef.current += 1
            initialSyncRerunRef.current = false
            if (pendingRef.current.length > 0) {
              void flush()
              return
            }
            const merged = mergeServerLayout(conflict.layout, foldedRef.current)
            if (merged !== null) applyLocal(merged)
            return
          }
          return
        }
      }
      revisionRef.current = 0
      serverLayoutRef.current = emptyLayout()
      syncedRef.current = true
      if (pendingRef.current.length > 0) void flush()
      return
    }

    revisionRef.current = response.revision
    serverLayoutRef.current = docToLayout(response.layout)
    syncedRef.current = true
    if (pendingRef.current.length > 0) {
      // Keep the optimistic local layout; the queued ops replay against this revision.
      void flush()
      return
    }
    const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
    if (merged !== null) applyLocal(merged)
  }, [applyLocal, dropPendingOps, flush, markUnsupported])

  const refreshSynced = useCallback(async (): Promise<void> => {
    if (disposedRef.current || unsupportedRef.current) return
    const requestId = ++syncRequestSeqRef.current
    const epoch = stateEpochRef.current
    let response: WorkbenchLayoutResponse
    try {
      response = await getWorkbenchLayout()
    } catch (error) {
      if (disposedRef.current || requestId !== syncRequestSeqRef.current) return
      if (error instanceof ApiError && isUnsupportedStatus(error)) markUnsupported()
      return
    }
    if (disposedRef.current || unsupportedRef.current) return
    if (requestId !== syncRequestSeqRef.current) return
    if (stateEpochRef.current !== epoch) return
    revisionRef.current = response.revision
    serverLayoutRef.current = docToLayout(response.layout)
    if (pendingRef.current.length > 0) {
      void flush()
      return
    }
    const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
    if (merged !== null && JSON.stringify(merged) !== JSON.stringify(layoutRef.current)) {
      applyLocal(merged)
    }
  }, [applyLocal, flush, markUnsupported])

  const syncNow = useCallback(async (): Promise<void> => {
    if (disposedRef.current || unsupportedRef.current) return
    if (!syncedRef.current) {
      if (initialSyncLockRef.current) {
        initialSyncRerunRef.current = true
        return
      }
      initialSyncLockRef.current = true
      try {
        await runInitialSync()
      } finally {
        initialSyncLockRef.current = false
      }
      if (initialSyncRerunRef.current && !disposedRef.current && !unsupportedRef.current) {
        initialSyncRerunRef.current = false
        void syncNow()
      }
      return
    }
    await refreshSynced()
  }, [refreshSynced, runInitialSync])

  const update = useCallback((
    updater: (current: BotFolderLayout) => BotFolderLayout,
    options?: BotFolderUpdateOptions,
  ): void => {
    const previous = layoutRef.current
    const next = updater(previous)
    if (next === previous) return
    applyLocal(next, true)
    stateEpochRef.current += 1
    if (options?.op === undefined || unsupportedRef.current) return
    const opId = newOpId()
    const entry: PendingLayoutOp = {
      opId,
      op: { ...options.op, opId } as WorkbenchLayoutOp,
      ...(options.tempFolderId !== undefined ? { tempFolderId: options.tempFolderId } : {}),
      order: nextOrder(),
    }
    pendingRef.current.push(entry)
    writePersistedPendingOp(entry)
    if (syncedRef.current) void flush()
    else void syncNow()
  }, [applyLocal, flush, nextOrder, syncNow])

  const dismissSyncError = useCallback((): void => {
    setSyncError(null)
  }, [])

  const retrySync = useCallback((): void => {
    setSyncError(null)
    if (syncedRef.current) void flush()
    void syncNow()
  }, [flush, syncNow])

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (typeof window !== 'undefined' && event.storageArea !== null && event.storageArea !== window.localStorage) {
        return
      }
      if (event.key === null) {
        pendingRef.current = []
        stateEpochRef.current += 1
        applyLocal(emptyLayout(), false)
        return
      }
      if (event.key.startsWith(BOT_FOLDERS_PENDING_STORAGE_PREFIX)) {
        const keyOpId = event.key.slice(BOT_FOLDERS_PENDING_STORAGE_PREFIX.length)
        if (event.newValue === null) {
          if (inFlightOpIdRef.current === keyOpId) return
          const before = pendingRef.current.length
          pendingRef.current = pendingRef.current.filter((entry) => entry.opId !== keyOpId)
          if (pendingRef.current.length !== before) stateEpochRef.current += 1
          return
        }
        const parsed = parsePendingLayoutOp(event.newValue)
        if (parsed === null || pendingLayoutOpStorageKey(parsed.opId) !== event.key) return
        orderRef.current = Math.max(orderRef.current, parsed.order)
        const entry = toPendingOp(parsed)
        const existing = pendingRef.current.findIndex((item) => item.opId === parsed.opId)
        if (existing !== -1) {
          pendingRef.current[existing] = entry
        } else {
          pendingRef.current.push(entry)
          pendingRef.current.sort(comparePendingOps)
        }
        stateEpochRef.current += 1
        if (syncedRef.current && !inFlightRef.current) void flush()
        return
      }
      if (event.key !== BOT_FOLDERS_STORAGE_KEY) return
      const parsed = parseStoredLayout(event.newValue)
      if (parsed.invalid) {
        if (event.newValue !== null && typeof window !== 'undefined') {
          backupInvalidLayout(window.localStorage, event.newValue)
        }
        applyLocal(emptyLayout(), false)
        return
      }
      const incoming = parsed.layout
      if (pendingRef.current.length > 0) {
        // Another window rewrote the cache while this window has unconfirmed
        // ops: adopt its layout and replay our pending ops on top for display.
        const folded = foldedByFolderId(layoutRef.current)
        let coordinated = incoming
        for (const entry of [...pendingRef.current].sort(comparePendingOps)) {
          coordinated = applyLayoutOpLocally(coordinated, entry.op, {
            ...(entry.tempFolderId !== undefined ? { tempFolderId: entry.tempFolderId } : {}),
            folded,
          })
        }
        applyLocal(coordinated, false)
        return
      }
      applyLocal(incoming, false)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [applyLocal, flush])

  useEffect(() => {
    disposedRef.current = false
    void syncNow()
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void syncNow()
    }, POLL_MS)
    const onFocus = (): void => { void syncNow() }
    const onVisibility = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void syncNow()
      }
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposedRef.current = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [syncNow])

  return { layout, update, syncError, dismissSyncError, retrySync }
}
