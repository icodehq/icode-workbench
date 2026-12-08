import type { FileBuffer } from './file-buffers'
import { bufferKey } from './file-buffers'
import type { FileWorkspaceTab, RestorableFileTabs, WorkspaceTabsState } from '../workspace-tabs'

export interface HotExitSnapshot extends RestorableFileTabs {
  version: 1
  buffers: Record<string, FileBuffer>
}

const DB_NAME = 'icode-web-hot-exit'
const STORE = 'state'
const CLIENT_KEY = 'icode.web.clientId'

export function hotExitClientId(): string {
  try {
    const existing = window.sessionStorage.getItem(CLIENT_KEY)
    if (existing !== null && existing.length > 0) return existing
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `client_${String(Date.now())}_${Math.random().toString(36).slice(2)}`
    window.sessionStorage.setItem(CLIENT_KEY, id)
    return id
  } catch {
    return ''
  }
}

/** Builds the persisted projection: file tabs and their buffers only. */
export function buildHotExitSnapshot(
  state: WorkspaceTabsState,
  buffers: Record<string, FileBuffer>,
): HotExitSnapshot {
  const worktrees: HotExitSnapshot['worktrees'] = {}
  const persistedBuffers: Record<string, FileBuffer> = {}
  for (const [worktreeKey, entry] of Object.entries(state.worktrees)) {
    const tabs: FileWorkspaceTab[] = entry.tabs
      .filter((tab): tab is FileWorkspaceTab => tab.kind === 'file')
      .map((tab) => ({ ...tab, preview: false, pinned: true, gotoLine: undefined }))
    if (tabs.length === 0) continue
    worktrees[worktreeKey] = {
      tabs,
      activeTabKey: tabs.some((tab) => tab.key === entry.activeTabKey)
        ? entry.activeTabKey
        : tabs[0]?.key ?? null,
    }
    for (const tab of tabs) {
      const key = bufferKey(tab.hostId, tab.repoId, tab.worktreeId, tab.path)
      const buffer = buffers[key]
      if (buffer === undefined) continue
      persistedBuffers[key] = buffer.load === 'loading'
        ? {
            ...buffer,
            load: 'failed',
            failure: 'The editor closed before this file finished loading. Reopen it to retry.',
            saving: false,
            conflict: null,
          }
        : { ...buffer, saving: false, conflict: null }
    }
  }
  return {
    version: 1,
    activeWorktreeKey: state.activeWorktreeKey,
    worktrees,
    buffers: persistedBuffers,
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    const finish = (db: IDBDatabase | null): void => {
      if (settled) return
      settled = true
      resolve(db)
    }
    try {
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE)
        }
      }
      request.onsuccess = () => finish(request.result)
      request.onerror = () => finish(null)
      request.onblocked = () => finish(null)
    } catch {
      finish(null)
    }
  })
}

export async function loadHotExit(clientId: string): Promise<HotExitSnapshot | null> {
  if (clientId === '') return null
  const db = await openDatabase()
  if (db === null) return null
  try {
    return await new Promise<HotExitSnapshot | null>((resolve) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(clientId)
      request.onsuccess = () => {
        const value = request.result as HotExitSnapshot | undefined
        resolve(value !== undefined && value.version === 1 ? value : null)
      }
      request.onerror = () => resolve(null)
    })
  } finally {
    db.close()
  }
}

export async function saveHotExit(clientId: string, snapshot: HotExitSnapshot): Promise<boolean> {
  if (clientId === '') return false
  const db = await openDatabase()
  if (db === null) return false
  try {
    return await new Promise<boolean>((resolve) => {
      const transaction = db.transaction(STORE, 'readwrite')
      transaction.objectStore(STORE).put(snapshot, clientId)
      transaction.oncomplete = () => resolve(true)
      transaction.onerror = () => resolve(false)
      transaction.onabort = () => resolve(false)
    })
  } catch {
    return false
  } finally {
    db.close()
  }
}
