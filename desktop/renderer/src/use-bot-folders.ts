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
  foldedByFolderId,
  mergeServerLayout,
  needsUnplacedMaterialization,
  remapFolderId,
  remapOpFolderId,
  toServerLayout,
  unplacedKnownKeys,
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
  syncError: string | null
  dismissSyncError: () => void
  retrySync: () => void
}

interface PendingLayoutOp {
  opId: string
  op: WorkbenchLayoutOp
  tempFolderId?: string
}

type SendOutcome =
  | { status: 'success'; response: WorkbenchLayoutResponse; beforeServer: BotFolderLayout }
  | { status: 'failed'; message: string; current?: WorkbenchLayoutResponse }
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
 * are mapped to authoritative server ops by the caller and flushed in order.
 * `folded` stays per-client in localStorage and is never sent to the server.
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
  const inFlightRef = useRef(false)
  const unsupportedRef = useRef(false)
  const disposedRef = useRef(false)

  const applyLocal = useCallback((next: BotFolderLayout, writeCache = true): void => {
    layoutRef.current = next
    foldedRef.current = foldedByFolderId(next)
    if (writeCache && typeof window !== 'undefined') {
      writeStoredLayout(window.localStorage, next)
    }
    setLayout(next)
  }, [])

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
          if (conflictRetries === 0) {
            conflictRetries += 1
            continue
          }
          return {
            status: 'failed',
            message: 'The sidebar layout changed elsewhere. Your latest change could not be saved.',
            current: conflict,
          }
        }
        if (error instanceof ApiError) {
          if (error.status === 404 || error.status === 405 || error.status === 501) {
            return { status: 'unsupported' }
          }
          if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
            return {
              status: 'failed',
              message: error.message || 'The sidebar layout could not be updated.',
              current: {
                layout: toServerLayout(serverLayoutRef.current),
                revision: revisionRef.current,
              },
            }
          }
        }
        return { status: 'offline' }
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
        const outcome = await sendHead(head)
        if (disposedRef.current) return
        if (outcome.status === 'offline') break
        if (outcome.status === 'unsupported') {
          unsupportedRef.current = true
          pendingRef.current = []
          break
        }
        if (outcome.status === 'failed') {
          pendingRef.current = []
          setSyncError(outcome.message)
          const current = outcome.current ?? {
            layout: toServerLayout(serverLayoutRef.current),
            revision: revisionRef.current,
          }
          revisionRef.current = current.revision
          serverLayoutRef.current = docToLayout(current.layout)
          syncedRef.current = true
          const merged = mergeServerLayout(current.layout, foldedRef.current)
          if (merged !== null) applyLocal(merged)
          break
        }
        pendingRef.current.shift()
        const { response, beforeServer } = outcome
        revisionRef.current = response.revision
        serverLayoutRef.current = docToLayout(response.layout)
        syncedRef.current = true
        if (head.op.type === 'create_folder' && head.tempFolderId !== undefined) {
          const created = findCreatedFolder(beforeServer, response, head.op.name, head.tempFolderId)
          if (created !== null && created !== head.tempFolderId) {
            const tempId = head.tempFolderId
            applyLocal(remapFolderId(layoutRef.current, tempId, created))
            pendingRef.current = pendingRef.current.map((item) => ({
              ...item,
              op: remapOpFolderId(item.op, tempId, created),
            }))
          }
        }
        if (pendingRef.current.length === 0) {
          const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
          if (merged !== null) applyLocal(merged)
        }
      }
    } finally {
      inFlightRef.current = false
    }
  }, [applyLocal, sendHead])

  const syncNow = useCallback(async (): Promise<void> => {
    if (disposedRef.current || unsupportedRef.current) return
    if (!syncedRef.current && inFlightRef.current) return
    let response: WorkbenchLayoutResponse
    try {
      response = await getWorkbenchLayout()
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)) {
        unsupportedRef.current = true
      }
      return
    }
    if (disposedRef.current || inFlightRef.current) return

    if (!syncedRef.current) {
      if (response.revision === 0) {
        const local = layoutRef.current
        const hasContent = local.folders.length > 0 || local.root.length > 0
        if (hasContent) {
          try {
            const seeded = await seedWorkbenchLayout(toServerLayout(local))
            if (disposedRef.current) return
            revisionRef.current = seeded.revision
            serverLayoutRef.current = docToLayout(seeded.layout)
            syncedRef.current = true
            pendingRef.current = []
            const merged = mergeServerLayout(seeded.layout, foldedRef.current)
            if (merged !== null) applyLocal(merged)
            return
          } catch (error) {
            if (error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)) {
              unsupportedRef.current = true
              return
            }
            const conflict = workbenchLayoutConflict(error)
            if (conflict !== null) {
              revisionRef.current = conflict.revision
              serverLayoutRef.current = docToLayout(conflict.layout)
              syncedRef.current = true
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
        void flush()
        return
      }
      const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
      if (merged !== null) applyLocal(merged)
      return
    }

    if (response.revision !== revisionRef.current || pendingRef.current.length > 0) {
      revisionRef.current = response.revision
      serverLayoutRef.current = docToLayout(response.layout)
      if (pendingRef.current.length > 0) {
        void flush()
        return
      }
      const merged = mergeServerLayout(response.layout, foldedByFolderId(layoutRef.current))
      if (merged !== null) applyLocal(merged)
    }
  }, [applyLocal, flush])

  const update = useCallback((
    updater: (current: BotFolderLayout) => BotFolderLayout,
    options?: BotFolderUpdateOptions,
  ): void => {
    const previous = layoutRef.current
    const next = updater(previous)
    if (next === previous) return
    applyLocal(next, true)
    if (options?.op === undefined || unsupportedRef.current) return
    const opId = newOpId()
    const op = { ...options.op, opId } as WorkbenchLayoutOp
    pendingRef.current.push({
      opId,
      op,
      ...(options.tempFolderId !== undefined ? { tempFolderId: options.tempFolderId } : {}),
    })
    if (syncedRef.current) void flush()
    else void syncNow()
  }, [applyLocal, flush, syncNow])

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
      if (event.key !== null && event.key !== BOT_FOLDERS_STORAGE_KEY) return
      if (event.key === null) {
        applyLocal(emptyLayout(), false)
        return
      }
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
        const folded = foldedByFolderId(incoming)
        const current = layoutRef.current
        applyLocal({
          ...current,
          folders: current.folders.map((folder) => ({
            ...folder,
            folded: folded.get(folder.id) ?? folder.folded,
          })),
        }, false)
        return
      }
      applyLocal(incoming, false)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [applyLocal])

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
