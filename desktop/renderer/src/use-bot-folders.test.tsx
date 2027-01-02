import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkbenchLayoutDocument,
  WorkbenchLayoutOp,
} from '@shared/client/types/workbench-layout'
import {
  BOT_FOLDERS_STORAGE_KEY,
  createFolder,
  deleteFolder,
  folderSlot,
  groupRoomKey,
  moveFolderUpDown,
  moveKeyToFolder,
  moveKeyUpDown,
  renameFolder,
  setFolderFolded,
  setFolderIcon,
  setFolderMembers,
  type BotFolderLayout,
} from './bot-folders'
import {
  BOT_FOLDERS_PENDING_STORAGE_PREFIX,
  opForCreateFolder,
  opForDeleteFolder,
  opForFolderUpDown,
  opForKeyUpDown,
  opForMoveKeyToFolder,
  opForRenameFolder,
  opForSetFolderIcon,
  opForSetFolderMembers,
  parsePendingLayoutOp,
  pendingLayoutOpStorageKey,
  serializePendingLayoutOp,
  type PersistedPendingLayoutOp,
} from './bot-folder-ops'
import { SYNC_ERROR_KEYS, useBotFolders, type BotFoldersStore } from './use-bot-folders'

const BOT_A = 'h1:bot_a'
const BOT_B = 'h1:bot_b'
const BOT_C = 'h1:bot_c'
const ROOM = groupRoomKey({ hostId: 'h1', id: 'grp_1' })

let root: Root | null = null
let container: HTMLDivElement | null = null
let store: BotFoldersStore | null = null

function Harness({ knownKeys }: { knownKeys: readonly string[] }) {
  store = useBotFolders(knownKeys)
  return null
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function normalizeName(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

function applyOp(document: WorkbenchLayoutDocument, op: WorkbenchLayoutOp, nextFolderId: () => string): WorkbenchLayoutDocument {
  const layout = clone(document)
  const placement = op.type === 'move_key' || op.type === 'move_folder' ? op.placement : null
  const removeKey = (key: string): void => {
    for (const folder of layout.folders) folder.keys = folder.keys.filter((entry) => entry !== key)
    layout.root = layout.root.filter((entry) => entry !== key)
  }
  const insertAt = (entries: string[], index: number, value: string): string[] => {
    const next = [...entries]
    next.splice(Math.max(0, Math.min(index, next.length)), 0, value)
    return next
  }
  switch (op.type) {
    case 'move_key': {
      removeKey(op.key)
      const target = op.target
      if (target.kind === 'folder') {
        const folder = layout.folders.find((entry) => entry.id === target.folderId)
        if (folder === undefined) throw new Error('folder missing')
        if (placement?.kind === 'first') folder.keys = insertAt(folder.keys, 0, op.key)
        else if (placement?.kind === 'last') folder.keys.push(op.key)
        else if (placement !== null) {
          const index = folder.keys.indexOf(placement.ref)
          if (index === -1) throw new Error('ref missing')
          folder.keys = insertAt(folder.keys, index + (placement.kind === 'after' ? 1 : 0), op.key)
        }
      } else if (placement?.kind === 'first') layout.root = insertAt(layout.root, 0, op.key)
      else if (placement?.kind === 'last') layout.root.push(op.key)
      else if (placement !== null) {
        const index = layout.root.indexOf(placement.ref)
        if (index === -1) throw new Error('ref missing')
        layout.root = insertAt(layout.root, index + (placement.kind === 'after' ? 1 : 0), op.key)
      }
      return layout
    }
    case 'move_folder': {
      const slot = folderSlot(op.folderId)
      const rest = layout.root.filter((entry) => entry !== slot)
      if (placement?.kind === 'first') layout.root = insertAt(rest, 0, slot)
      else if (placement?.kind === 'last') layout.root = [...rest, slot]
      else if (placement !== null) {
        const index = rest.indexOf(placement.ref)
        if (index === -1) throw new Error('ref missing')
        layout.root = insertAt(rest, index + (placement.kind === 'after' ? 1 : 0), slot)
      }
      return layout
    }
    case 'create_folder': {
      const name = op.name.trim()
      if (layout.folders.some((entry) => normalizeName(entry.name) === normalizeName(name))) {
        throw new Error(`a folder named "${name}" already exists`)
      }
      const keys = op.keys ?? []
      for (const key of keys) {
        if (layout.folders.some((folder) => folder.keys.includes(key))) {
          throw new Error(`key ${key} already belongs to another folder`)
        }
      }
      const id = nextFolderId()
      layout.folders.push({
        id, name, ...(op.icon ? { icon: op.icon } : {}), keys: [...keys],
      })
      layout.root = layout.root.filter((entry) => !keys.includes(entry))
      layout.root.push(folderSlot(id))
      return layout
    }
    case 'rename_folder': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) throw new Error('folder missing')
      folder.name = op.name.trim()
      return layout
    }
    case 'set_folder_icon': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) throw new Error('folder missing')
      if (op.icon) folder.icon = op.icon
      else delete folder.icon
      return layout
    }
    case 'delete_folder': {
      const index = layout.folders.findIndex((entry) => entry.id === op.folderId)
      if (index === -1) throw new Error('folder missing')
      const folder = layout.folders[index]!
      const slot = folderSlot(folder.id)
      const slotIndex = layout.root.indexOf(slot)
      if (slotIndex === -1) layout.root.push(...folder.keys)
      else layout.root.splice(slotIndex, 1, ...folder.keys)
      layout.folders.splice(index, 1)
      return layout
    }
    case 'set_folder_members': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) throw new Error('folder missing')
      for (const key of op.keys) {
        const owner = layout.folders.find((entry) => entry.id !== folder.id && entry.keys.includes(key))
        if (owner !== undefined) throw new Error(`key ${key} already belongs to another folder`)
      }
      const current = folder.keys
      const nextSet = new Set(op.keys)
      const currentSet = new Set(current)
      const removed = current.filter((key) => !nextSet.has(key))
      const added = new Set(op.keys.filter((key) => !currentSet.has(key)))
      folder.keys = [...op.keys]
      layout.root = layout.root.filter((entry) => !added.has(entry))
      layout.root.push(...removed)
      return layout
    }
  }
}

class FakeLayoutBackend {
  layout: WorkbenchLayoutDocument = { version: 1, folders: [], root: [] }
  revision = 0
  appliedOps = new Set<string>()
  folderSeq = 0
  offline = false
  failValidationOnce = false
  forceConflict = false
  offlineAfterApplyOnce = false
  throwGenericOnce = false
  pausePosts = false
  postGates: Array<() => void> = []
  pauseNextGets = 0
  getGates: Array<{ resolve: () => void; response: Response }> = []
  pauseNextPuts = 0
  putGates: Array<() => void> = []
  calls: Array<{ method: string; url: string; body: any }> = []
  fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const url = String(input)
    const body = typeof init?.body === 'string' && init.body !== '' ? JSON.parse(init.body) : undefined
    this.calls.push({ method, url, body })
    if (method === 'POST' && this.pausePosts) {
      await new Promise<void>((resolve) => { this.postGates.push(resolve) })
    }
    if (method === 'POST' && this.throwGenericOnce) {
      this.throwGenericOnce = false
      throw new Error('unexpected renderer failure')
    }
    if (this.offline) {
      return jsonResponse(503, { error: { code: 'host_offline', message: 'offline' } })
    }
    if (url === '/v1/workbench/layout' && method === 'GET') {
      const snapshot = jsonResponse(200, { layout: clone(this.layout), revision: this.revision })
      if (this.pauseNextGets > 0) {
        this.pauseNextGets -= 1
        await new Promise<void>((resolve) => {
          this.getGates.push({ resolve, response: snapshot })
        })
      }
      return snapshot
    }
    if (url === '/v1/workbench/layout' && method === 'PUT') {
      if (this.pauseNextPuts > 0) {
        this.pauseNextPuts -= 1
        await new Promise<void>((resolve) => { this.putGates.push(resolve) })
      }
      if (this.revision === 0) {
        if (body.baseRevision !== undefined && body.baseRevision !== 0) {
          return this.conflictResponse()
        }
        this.layout = clone(body.layout)
        this.revision = 1
        return jsonResponse(200, { layout: clone(this.layout), revision: this.revision })
      }
      if (body.baseRevision !== this.revision) return this.conflictResponse()
      this.layout = clone(body.layout)
      this.revision += 1
      return jsonResponse(200, { layout: clone(this.layout), revision: this.revision })
    }
    if (url === '/v1/workbench/layout/ops' && method === 'POST') {
      return this.handleOps(body)
    }
    return jsonResponse(404, { error: { code: 'not_found', message: 'not found' } })
  })

  conflictResponse(): Response {
    return jsonResponse(409, {
      error: {
        code: 'layout_conflict',
        message: 'conflict',
        details: { layout: clone(this.layout), revision: this.revision },
      },
      layout: clone(this.layout),
      revision: this.revision,
    })
  }

  releasePost(): void {
    const gate = this.postGates.shift()
    gate?.()
  }

  releaseGet(): void {
    const gate = this.getGates.shift()
    gate?.resolve()
  }

  releasePut(): void {
    const gate = this.putGates.shift()
    gate?.()
  }

  handleOps(body: any): Response {
    if (this.forceConflict) return this.conflictResponse()
    if (this.failValidationOnce) {
      this.failValidationOnce = false
      return jsonResponse(400, { error: { code: 'invalid_request', message: 'the folder no longer exists' } })
    }
    const ops: WorkbenchLayoutOp[] = body.op ? [body.op] : (body.ops ?? [])
    const allApplied = ops.length > 0 && ops.every((op) => typeof op.opId === 'string' && this.appliedOps.has(op.opId))
    if (body.baseRevision !== this.revision) {
      if (allApplied) {
        return jsonResponse(200, { layout: clone(this.layout), revision: this.revision })
      }
      return this.conflictResponse()
    }
    let layout = clone(this.layout)
    let revision = this.revision
    try {
      for (const op of ops) {
        if (op.opId !== undefined && this.appliedOps.has(op.opId)) continue
        const next = applyOp(layout, op, () => {
          this.folderSeq += 1
          return `fld_srv_${this.folderSeq}`
        })
        if (JSON.stringify(next) !== JSON.stringify(layout)) {
          layout = next
          revision += 1
        }
        if (op.opId !== undefined) this.appliedOps.add(op.opId)
      }
    } catch (error) {
      return jsonResponse(400, {
        error: { code: 'invalid_request', message: error instanceof Error ? error.message : 'invalid op' },
      })
    }
    this.layout = layout
    this.revision = revision
    if (this.offlineAfterApplyOnce) {
      this.offlineAfterApplyOnce = false
      return jsonResponse(503, { error: { code: 'host_offline', message: 'response lost' } })
    }
    return jsonResponse(200, { layout: clone(this.layout), revision: this.revision })
  }

  posts(): Array<{ method: string; url: string; body: any }> {
    return this.calls.filter((call) => call.method === 'POST')
  }
}

function seedLocal(value: BotFolderLayout): void {
  window.localStorage.setItem(BOT_FOLDERS_STORAGE_KEY, JSON.stringify(value))
}

function storedLayout(): BotFolderLayout {
  const raw = window.localStorage.getItem(BOT_FOLDERS_STORAGE_KEY)
  if (raw === null) throw new Error('stored layout missing')
  return JSON.parse(raw) as BotFolderLayout
}

function persistedPendingOps(): PersistedPendingLayoutOp[] {
  const out: PersistedPendingLayoutOp[] = []
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (key === null || !key.startsWith(BOT_FOLDERS_PENDING_STORAGE_PREFIX)) continue
    const parsed = parsePendingLayoutOp(window.localStorage.getItem(key))
    if (parsed !== null && pendingLayoutOpStorageKey(parsed.opId) === key) out.push(parsed)
  }
  return out.sort((left, right) => left.order - right.order || left.opId.localeCompare(right.opId))
}

function pendingStorageKeys(): string[] {
  const keys: string[] = []
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (key !== null && key.startsWith(BOT_FOLDERS_PENDING_STORAGE_PREFIX)) keys.push(key)
  }
  return keys
}

async function settle(rounds = 6): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function unmount(): Promise<void> {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  store = null
}

async function mount(knownKeys: readonly string[] = []): Promise<BotFoldersStore> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const element = createElement(Harness, { knownKeys })
  await act(async () => {
    root?.render(element)
  })
  await settle()
  if (store === null) throw new Error('hook did not render')
  return store
}

let backend: FakeLayoutBackend

beforeEach(() => {
  backend = new FakeLayoutBackend()
  vi.stubGlobal('fetch', backend.fetch)
  document.cookie = 'icode_csrf=csrf-token; path=/'
})

afterEach(async () => {
  await unmount()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  document.cookie = 'icode_csrf=; Max-Age=0; path=/'
})

describe('useBotFolders server sync and migration', () => {
  it('seeds local layout to an empty server with folded stripped', async () => {
    const local: BotFolderLayout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', icon: '🚀', folded: true, keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_B],
    }
    seedLocal(local)
    await mount([BOT_A, BOT_B])
    const put = backend.calls.find((call) => call.method === 'PUT')
    expect(put).toBeDefined()
    expect(JSON.stringify(put?.body.layout)).not.toContain('folded')
    expect(put?.body.layout).toEqual({
      version: 1,
      folders: [{ id: 'f1', name: 'Product', icon: '🚀', keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_B],
    })
    expect(backend.revision).toBe(1)
    expect(store!.layout.folders[0]?.folded).toBe(true)
    expect(storedLayout().folders[0]?.folded).toBe(true)
  })

  it('adopts server layout over local cache while keeping local folded by folder id', async () => {
    seedLocal({
      version: 1,
      folders: [{ id: 'f2', name: 'Old name', folded: true, keys: [BOT_C] }],
      root: [folderSlot('f2'), BOT_A],
    })
    backend.layout = {
      version: 1,
      folders: [
        { id: 'f1', name: 'Product', keys: [BOT_A] },
        { id: 'f2', name: 'Ops', keys: [BOT_C] },
        { id: 'f3', name: 'New', keys: [] },
      ],
      root: [folderSlot('f1'), BOT_B, folderSlot('f2'), folderSlot('f3')],
    }
    backend.revision = 4
    await mount([BOT_A, BOT_B, BOT_C])
    expect(backend.calls.some((call) => call.method === 'PUT')).toBe(false)
    expect(store!.layout.folders.map((folder) => folder.name)).toEqual(['Product', 'Ops', 'New'])
    expect(store!.layout.folders.map((folder) => folder.folded)).toEqual([false, true, false])
    expect(store!.layout.root).toEqual([folderSlot('f1'), BOT_B, folderSlot('f2'), folderSlot('f3')])
    expect(storedLayout()).toEqual(store!.layout)
  })

  it('stays local-only without seeding when both server and local are empty', async () => {
    await mount([BOT_A])
    expect(backend.calls.some((call) => call.method === 'PUT')).toBe(false)
    expect(store!.layout).toEqual({ version: 1, folders: [], root: [] })
    expect(backend.revision).toBe(0)
  })

  it('keeps local edits while offline and flushes them on reconnect/focus', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [] }],
      root: [folderSlot('f1'), BOT_C],
    }
    backend.revision = 1
    const mounted = await mount([BOT_C])
    backend.offline = true
    const op = opForMoveKeyToFolder(store!.layout, BOT_C, 'f1')
    expect(op).not.toBeNull()
    await act(async () => {
      mounted.update((current) => moveKeyToFolder(current, BOT_C, 'f1'), { op: op! })
    })
    await settle()
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_C])
    expect(backend.layout.folders[0]?.keys).toEqual([])
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_C])

    backend.offline = false
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle()
    expect(backend.layout.folders[0]?.keys).toEqual([BOT_C])
    expect(backend.revision).toBe(2)
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_C])
  })

  it('remaps optimistic folder ids and queued ops after create confirmation', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    const mounted = await mount([BOT_A])
    backend.pausePosts = true
    await act(async () => {
      const op = opForCreateFolder({ name: 'Temp', keys: [] })
      mounted.update((current) => createFolder(current, {
        id: 'fld_tmp', name: 'Temp', keys: [],
      }), { op, tempFolderId: 'fld_tmp' })
    })
    await settle(2)
    await act(async () => {
      mounted.update((current) => setFolderFolded(current, 'fld_tmp', true))
    })
    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_A, 'fld_tmp')
      mounted.update((current) => moveKeyToFolder(current, BOT_A, 'fld_tmp'), { op: op! })
    })
    await settle(2)
    expect(store!.layout.folders[0]?.id).toBe('fld_tmp')

    backend.releasePost()
    await settle(4)
    expect(backend.layout.folders[0]?.id).toBe('fld_srv_1')
    expect(store!.layout.folders[0]?.id).toBe('fld_srv_1')
    expect(store!.layout.folders[0]?.folded).toBe(true)
    backend.releasePost()
    await settle(4)
    const second = backend.posts()[1]?.body.op
    expect(second?.target).toEqual({ kind: 'folder', folderId: 'fld_srv_1' })
    expect(backend.layout.folders[0]?.keys).toEqual([BOT_A])
    expect(store!.layout.folders[0]).toMatchObject({ id: 'fld_srv_1', folded: true, keys: [BOT_A] })
    expect(backend.revision).toBe(3)
  })

  it('replays a conflicted op once against the refreshed revision', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_C],
    }
    backend.revision = 1
    const mounted = await mount([BOT_A, BOT_C])
    // Remote client changed the root while this window was open.
    backend.layout.root.push('h1:bot_remote')
    backend.revision = 2
    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_C, 'f1')
      mounted.update((current) => moveKeyToFolder(current, BOT_C, 'f1'), { op: op! })
    })
    await settle()
    expect(store!.syncError).toBeNull()
    expect(backend.revision).toBe(3)
    expect(backend.layout.folders[0]?.keys).toEqual([BOT_A, BOT_C])
    expect(store!.layout.root).toEqual([folderSlot('f1'), 'h1:bot_remote'])
    expect(backend.posts()).toHaveLength(2)
    expect(backend.posts()[0]?.body.baseRevision).toBe(1)
    expect(backend.posts()[1]?.body.baseRevision).toBe(2)
  })

  it('rolls back and surfaces an inline error when an op is rejected', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_C],
    }
    backend.revision = 1
    const mounted = await mount([BOT_A, BOT_C])
    backend.failValidationOnce = true
    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_C, 'f1')
      mounted.update((current) => moveKeyToFolder(current, BOT_C, 'f1'), { op: op! })
    })
    await settle()
    expect(store!.syncError).toBe(SYNC_ERROR_KEYS.rejected)
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_A])
    expect(store!.layout.root).toEqual([folderSlot('f1'), BOT_C])
    expect(storedLayout()).toEqual(store!.layout)
    await act(async () => { store!.dismissSyncError() })
    expect(store!.syncError).toBeNull()

    backend.forceConflict = true
    await act(async () => {
      const op = opForRenameFolder('f1', 'Renamed')
      mounted.update((current) => renameFolder(current, 'f1', 'Renamed'), { op })
    })
    await settle()
    expect(store!.syncError).toBe(SYNC_ERROR_KEYS.conflict)
    expect(store!.layout.folders[0]?.name).toBe('Product')
    expect(pendingStorageKeys()).toEqual([])

    backend.forceConflict = false
    backend.throwGenericOnce = true
    await act(async () => {
      const op = opForRenameFolder('f1', 'Renamed Again')
      mounted.update((current) => renameFolder(current, 'f1', 'Renamed Again'), { op })
    })
    await settle()
    expect(store!.syncError).toBe(SYNC_ERROR_KEYS.generic)
    expect(store!.layout.folders[0]?.name).toBe('Product')
    expect(pendingStorageKeys()).toEqual([])
  })

  it('keeps folded local-only and preserves it across server confirmations', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [BOT_A] }],
      root: [folderSlot('f1')],
    }
    backend.revision = 1
    const mounted = await mount([BOT_A])
    const postsBefore = backend.posts().length
    await act(async () => {
      mounted.update((current) => setFolderFolded(current, 'f1', true))
    })
    await settle(2)
    expect(backend.posts().length).toBe(postsBefore)
    expect(store!.layout.folders[0]?.folded).toBe(true)
    expect(storedLayout().folders[0]?.folded).toBe(true)

    await act(async () => {
      const op = opForRenameFolder('f1', 'Renamed')
      mounted.update((current) => renameFolder(current, 'f1', 'Renamed'), { op })
    })
    await settle()
    expect(backend.layout.folders[0]?.name).toBe('Renamed')
    expect(store!.layout.folders[0]).toMatchObject({ name: 'Renamed', folded: true })
    expect(storedLayout().folders[0]?.folded).toBe(true)
  })

  it('adopts storage events from other windows when idle', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    const mounted = await mount([BOT_A])
    const other: BotFolderLayout = {
      version: 1,
      folders: [{ id: 'f9', name: 'Other', folded: true, keys: [BOT_A] }],
      root: [folderSlot('f9')],
    }
    const raw = JSON.stringify(other)
    await act(async () => {
      window.localStorage.setItem(BOT_FOLDERS_STORAGE_KEY, raw)
      window.dispatchEvent(new StorageEvent('storage', {
        key: BOT_FOLDERS_STORAGE_KEY,
        newValue: raw,
        storageArea: window.localStorage,
      }))
    })
    expect(store!.layout).toEqual(other)

    // While an op is pending, incoming order is ignored and folded state is merged.
    backend.pausePosts = true
    await act(async () => {
      const op = opForDeleteFolder('f9')
      mounted.update((current) => deleteFolder(current, 'f9'), { op })
    })
    await settle(2)
    expect(store!.layout.folders).toEqual([])
    const incoming: BotFolderLayout = {
      version: 1,
      folders: [{ id: 'f9', name: 'Other', folded: false, keys: [] }],
      root: [folderSlot('f9'), BOT_B],
    }
    const incomingRaw = JSON.stringify(incoming)
    await act(async () => {
      window.localStorage.setItem(BOT_FOLDERS_STORAGE_KEY, incomingRaw)
      window.dispatchEvent(new StorageEvent('storage', {
        key: BOT_FOLDERS_STORAGE_KEY,
        newValue: incomingRaw,
        storageArea: window.localStorage,
      }))
    })
    expect(store!.layout.folders).toEqual([])
    backend.releasePost()
    await settle(4)
  })

  it('refreshes on focus when the remote revision advances and preserves folded', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_B],
    }
    backend.revision = 3
    const mounted = await mount([BOT_A, BOT_B])
    await act(async () => {
      mounted.update((current) => setFolderFolded(current, 'f1', true))
    })
    backend.layout = {
      version: 1,
      folders: [
        { id: 'f1', name: 'Product', keys: [BOT_A, BOT_B] },
        { id: 'f2', name: 'New', keys: [] },
      ],
      root: [folderSlot('f1'), folderSlot('f2')],
    }
    backend.revision = 5
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle()
    expect(store!.layout.folders.map((folder) => folder.id)).toEqual(['f1', 'f2'])
    expect(store!.layout.folders[0]).toMatchObject({ folded: true, keys: [BOT_A, BOT_B] })
    expect(store!.layout.folders[1]?.folded).toBe(false)
  })

  it('retries idempotently after a lost create response without duplicating folders', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    const mounted = await mount([BOT_A])
    backend.offlineAfterApplyOnce = true
    await act(async () => {
      const op = opForCreateFolder({ name: 'Once', keys: [] })
      mounted.update((current) => createFolder(current, {
        id: 'fld_tmp', name: 'Once', keys: [],
      }), { op, tempFolderId: 'fld_tmp' })
    })
    await settle()
    expect(backend.layout.folders).toHaveLength(1)
    expect(backend.layout.folders[0]?.id).toBe('fld_srv_1')
    expect(store!.layout.folders[0]?.id).toBe('fld_tmp')
    expect(backend.revision).toBe(2)

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle()
    expect(backend.layout.folders).toHaveLength(1)
    expect(backend.revision).toBe(2)
    expect(store!.layout.folders).toHaveLength(1)
    expect(store!.layout.folders[0]?.id).toBe('fld_srv_1')
    expect(store!.syncError).toBeNull()
  })

  it('maps every sidebar mutation to its server op', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [BOT_A] }],
      root: [folderSlot('f1'), BOT_B, BOT_C],
    }
    backend.revision = 1
    const mounted = await mount([BOT_A, BOT_B, BOT_C])

    await act(async () => {
      const op = opForSetFolderIcon('f1', '🧪')
      mounted.update((current) => setFolderIcon(current, 'f1', '🧪'), { op })
    })
    await settle()
    await act(async () => {
      const op = opForSetFolderMembers('f1', [BOT_A, BOT_B])
      mounted.update((current) => setFolderMembers(current, 'f1', [BOT_A, BOT_B]), { op })
    })
    await settle()
    await act(async () => {
      const base = store!.layout
      const op = opForKeyUpDown(base, BOT_B, -1, (key) => key !== ROOM)
      mounted.update((current) => moveKeyUpDown(current, BOT_B, -1, () => true), op ? { op } : undefined)
    })
    await settle()
    await act(async () => {
      const base = store!.layout
      const op = opForFolderUpDown(base, 'f1', 1, () => true)
      mounted.update((current) => moveFolderUpDown(current, 'f1', 1, () => true), op ? { op } : undefined)
    })
    await settle()
    await act(async () => {
      const op = opForDeleteFolder('f1')
      mounted.update((current) => deleteFolder(current, 'f1'), { op })
    })
    await settle()

    const types = backend.posts().map((call) => call.body.op?.type)
    expect(types).toEqual([
      'set_folder_icon', 'set_folder_members', 'move_key', 'move_folder', 'delete_folder',
    ])
    expect(backend.posts().every((call) => typeof call.body.op?.opId === 'string')).toBe(true)
    expect(store!.layout.folders).toEqual([])
  })

  it('restores persisted pending ops after reload and remaps create temp ids with stable opIds', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    await mount([BOT_A])
    expect(store!.layout.root).toEqual([BOT_A])

    backend.offline = true
    await act(async () => {
      const op = opForCreateFolder({ name: 'Reloaded', keys: [] })
      store!.update((current) => createFolder(current, {
        id: 'fld_tmp_reload', name: 'Reloaded', keys: [],
      }), { op, tempFolderId: 'fld_tmp_reload' })
    })
    await settle(3)
    await act(async () => {
      store!.update((current) => setFolderFolded(current, 'fld_tmp_reload', true))
    })
    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_A, 'fld_tmp_reload')
      store!.update((current) => moveKeyToFolder(current, BOT_A, 'fld_tmp_reload'), { op: op! })
    })
    await settle(4)

    const persisted = persistedPendingOps()
    expect(persisted.map((entry) => entry.op.type)).toEqual(['create_folder', 'move_key'])
    const opIds = persisted.map((entry) => entry.opId)
    expect(persisted[1]?.tempFolderId).toBeUndefined()
    expect(persisted[1]?.op).toMatchObject({
      type: 'move_key',
      target: { kind: 'folder', folderId: 'fld_tmp_reload' },
    })
    expect(store!.layout.folders[0]?.folded).toBe(true)

    const postsBeforeReload = backend.posts().length
    await unmount()
    expect(persistedPendingOps().map((entry) => entry.opId)).toEqual(opIds)

    backend.offline = false
    await mount([BOT_A])
    await settle(12)

    expect(backend.layout.folders).toHaveLength(1)
    const serverFolder = backend.layout.folders[0]!
    expect(serverFolder.id).toMatch(/^fld_srv_/)
    expect(serverFolder.keys).toEqual([BOT_A])
    expect(store!.layout.folders[0]).toMatchObject({
      id: serverFolder.id, name: 'Reloaded', folded: true, keys: [BOT_A],
    })
    expect(storedLayout().folders[0]).toMatchObject({ id: serverFolder.id, folded: true })
    expect(persistedPendingOps()).toEqual([])
    expect(pendingStorageKeys()).toEqual([])
    const posted = backend.posts().slice(postsBeforeReload)
    expect(posted).toHaveLength(2)
    expect(posted[0]?.body.op.opId).toBe(opIds[0])
    expect(posted[0]?.body.op.type).toBe('create_folder')
    expect(posted[1]?.body.op.opId).toBe(opIds[1])
    expect(posted[1]?.body.op.target).toEqual({ kind: 'folder', folderId: serverFolder.id })
  })

  it('keeps ops created while a seed PUT is in flight', async () => {
    seedLocal({
      version: 1,
      folders: [{ id: 'f1', name: 'Product', folded: false, keys: [] }],
      root: [folderSlot('f1'), BOT_B],
    })
    backend.revision = 0
    backend.pauseNextPuts = 1
    await mount([BOT_B])
    expect(backend.putGates).toHaveLength(1)
    const seedCall = backend.calls.find((call) => call.method === 'PUT')
    expect(seedCall?.body.layout.folders[0].keys).toEqual([])

    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_B, 'f1')
      store!.update((current) => moveKeyToFolder(current, BOT_B, 'f1'), { op: op! })
    })
    await settle(2)
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_B])
    expect(persistedPendingOps()).toHaveLength(1)
    // The seed snapshot was taken before the new op; it stays on disk until
    // the seed resolves and the new op flushes on top of it.
    expect(seedCall?.body.layout.folders[0].keys).toEqual([])

    backend.releasePut()
    await settle(12)
    expect(backend.revision).toBe(2)
    expect(backend.layout.folders[0]?.keys).toEqual([BOT_B])
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_B])
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_B])
    expect(persistedPendingOps()).toEqual([])
    expect(pendingStorageKeys()).toEqual([])
    const posted = backend.posts()
    expect(posted).toHaveLength(1)
    expect(posted[0]?.body.op.type).toBe('move_key')
    expect(posted[0]?.body.baseRevision).toBe(1)
  })

  it('discards a stale GET that resolves after an op succeeds', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [] }],
      root: [folderSlot('f1'), BOT_C],
    }
    backend.revision = 2
    await mount([BOT_C])

    backend.pauseNextGets = 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle(2)
    expect(backend.getGates).toHaveLength(1)

    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_C, 'f1')
      store!.update((current) => moveKeyToFolder(current, BOT_C, 'f1'), { op: op! })
    })
    await settle(4)
    expect(backend.revision).toBe(3)
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_C])

    // The slow GET carries the pre-op snapshot (revision 2); it must be dropped.
    backend.releaseGet()
    await settle(4)
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_C])
    expect(store!.layout.root).toEqual([folderSlot('f1')])
    expect(store!.syncError).toBeNull()

    await act(async () => {
      const op = opForMoveKeyToFolder(store!.layout, BOT_C, null)
      store!.update((current) => moveKeyToFolder(current, BOT_C, null), { op: op! })
    })
    await settle(4)
    const lastPost = backend.posts().at(-1)
    expect(lastPost?.body.baseRevision).toBe(3)
    expect(backend.revision).toBe(4)
    expect(store!.layout.root).toEqual([folderSlot('f1'), BOT_C])
  })

  it('discards a slow GET that resolves after a newer GET', async () => {
    backend.layout = {
      version: 1,
      folders: [{ id: 'f1', name: 'Product', keys: [] }],
      root: [folderSlot('f1'), BOT_B],
    }
    backend.revision = 1
    await mount([BOT_B])

    backend.pauseNextGets = 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle(2)
    expect(backend.getGates).toHaveLength(1)

    backend.layout = {
      version: 1,
      folders: [
        { id: 'f1', name: 'Product', keys: [BOT_B] },
        { id: 'f2', name: 'New', keys: [] },
      ],
      root: [folderSlot('f1'), folderSlot('f2')],
    }
    backend.revision = 5
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle(4)
    expect(store!.layout.folders.map((folder) => folder.id)).toEqual(['f1', 'f2'])
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_B])

    backend.releaseGet()
    await settle(4)
    expect(store!.layout.folders.map((folder) => folder.id)).toEqual(['f1', 'f2'])
    expect(store!.layout.folders[0]?.keys).toEqual([BOT_B])
    expect(store!.layout.root).toEqual([folderSlot('f1'), folderSlot('f2')])

    await act(async () => {
      const op = opForRenameFolder('f2', 'Newer')
      store!.update((current) => renameFolder(current, 'f2', 'Newer'), { op })
    })
    await settle(4)
    const lastPost = backend.posts().at(-1)
    expect(lastPost?.body.baseRevision).toBe(5)
    expect(backend.revision).toBe(6)
    expect(store!.layout.folders[1]?.name).toBe('Newer')
  })

  it('keeps per-op pending keys from other windows and cleans only its own queue entries', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    await mount([BOT_A])
    backend.pausePosts = true

    const otherKey = pendingLayoutOpStorageKey('op_other_window')
    const otherRaw = serializePendingLayoutOp({
      opId: 'op_other_window',
      op: {
        type: 'move_key', key: BOT_C,
        target: { kind: 'root' }, placement: { kind: 'last' },
      },
      order: 1,
    })
    window.localStorage.setItem(otherKey, otherRaw)

    await act(async () => {
      const op = opForCreateFolder({ name: 'Local', keys: [] })
      store!.update((current) => createFolder(current, {
        id: 'fld_local_tmp', name: 'Local', keys: [],
      }), { op, tempFolderId: 'fld_local_tmp' })
    })
    await settle(2)
    expect(pendingStorageKeys()).toContain(otherKey)
    expect(pendingStorageKeys()).toHaveLength(2)
    const ownKeys = pendingStorageKeys().filter((key) => key !== otherKey)
    expect(ownKeys).toHaveLength(1)

    backend.releasePost()
    await settle(8)
    expect(pendingStorageKeys()).toEqual([otherKey])
    expect(parsePendingLayoutOp(window.localStorage.getItem(otherKey))?.opId).toBe('op_other_window')
    expect(backend.layout.folders[0]?.name).toBe('Local')

    // A storage event from the other window's pending key is adopted and flushed.
    backend.pausePosts = false
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: otherKey,
        newValue: otherRaw,
        storageArea: window.localStorage,
      }))
    })
    await settle(8)
    expect(pendingStorageKeys()).toEqual([])
    expect(backend.layout.root.at(-1)).toBe(BOT_C)
    expect(store!.layout.root).toContain(BOT_C)
  })

  it('strictly ignores corrupt persisted pending ops', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 1
    window.localStorage.setItem(pendingLayoutOpStorageKey('op_broken_json'), '{not json')
    window.localStorage.setItem(pendingLayoutOpStorageKey('op_wrong_version'), JSON.stringify({
      version: 2, opId: 'op_wrong_version', order: 1,
      op: { type: 'delete_folder', folderId: 'f1' },
    }))
    window.localStorage.setItem(pendingLayoutOpStorageKey('op_bad_op'), JSON.stringify({
      version: 1, opId: 'op_bad_op', order: 2,
      op: { type: 'create_folder', name: 42 },
    }))
    window.localStorage.setItem(pendingLayoutOpStorageKey('op_bad_temp'), JSON.stringify({
      version: 1, opId: 'op_bad_temp', order: 3, tempFolderId: 99,
      op: { type: 'create_folder', name: 'Bad', keys: [] },
    }))
    await mount([BOT_A])
    await settle(2)
    expect(store!.layout.root).toEqual([BOT_A])
    expect(backend.posts()).toEqual([])
    expect(persistedPendingOps()).toEqual([])
    expect(pendingStorageKeys()).toEqual([])
  })

  it('accepts the newest GET when the server layout rebuilds with a lower revision', async () => {
    backend.layout = { version: 1, folders: [], root: [BOT_A] }
    backend.revision = 5
    await mount([BOT_A, BOT_B])
    backend.layout = { version: 1, folders: [], root: [BOT_B] }
    backend.revision = 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle(4)
    expect(store!.layout.root).toEqual([BOT_B])

    await act(async () => {
      const op = opForCreateFolder({ name: 'After rebuild', keys: [] })
      store!.update((current) => createFolder(current, {
        id: 'fld_after_rebuild', name: 'After rebuild', keys: [],
      }), { op, tempFolderId: 'fld_after_rebuild' })
    })
    await settle(6)
    const lastPost = backend.posts().at(-1)
    expect(lastPost?.body.baseRevision).toBe(1)
    expect(backend.revision).toBeGreaterThan(1)
  })
})
