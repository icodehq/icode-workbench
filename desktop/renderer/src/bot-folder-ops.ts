/**
 * Mapping between desktop sidebar layout mutations and the authoritative
 * server layout ops. Pure so drag/dialog behavior and server op semantics stay
 * aligned in tests.
 */
import type {
  CreateFolderLayoutOp,
  DeleteFolderLayoutOp,
  MoveFolderLayoutOp,
  MoveKeyLayoutOp,
  RenameFolderLayoutOp,
  SetFolderIconLayoutOp,
  SetFolderMembersLayoutOp,
  WorkbenchLayoutDocument,
  WorkbenchLayoutOp,
  WorkbenchLayoutPlacement,
  WorkbenchLayoutTarget,
} from '@shared/client/types/workbench-layout'
import {
  folderContainingKey,
  folderSlot,
  isFolderSlot,
  validateLayout,
  type BotFolderDragSource,
  type BotFolderDropTarget,
  type BotFolderLayout,
} from './bot-folders'

export function toServerLayout(layout: BotFolderLayout): WorkbenchLayoutDocument {
  return {
    version: 1,
    folders: layout.folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      ...(folder.icon !== undefined && folder.icon !== '' ? { icon: folder.icon } : {}),
      keys: [...folder.keys],
    })),
    root: [...layout.root],
  }
}

export function foldedByFolderId(layout: BotFolderLayout): Map<string, boolean> {
  return new Map(layout.folders.map((folder) => [folder.id, folder.folded]))
}

export function mergeServerLayout(
  document: WorkbenchLayoutDocument,
  folded: ReadonlyMap<string, boolean>,
): BotFolderLayout | null {
  const candidate = {
    version: document.version,
    folders: document.folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      ...(folder.icon !== undefined && folder.icon !== '' ? { icon: folder.icon } : {}),
      folded: folded.get(folder.id) ?? false,
      keys: [...folder.keys],
    })),
    root: [...document.root],
  }
  return validateLayout(candidate)
}

export function remapFolderId(layout: BotFolderLayout, from: string, to: string): BotFolderLayout {
  if (from === to) return layout
  const fromSlot = folderSlot(from)
  const toSlot = folderSlot(to)
  return {
    ...layout,
    folders: layout.folders.map((folder) => (
      folder.id === from ? { ...folder, id: to } : folder
    )),
    root: layout.root.map((entry) => (entry === fromSlot ? toSlot : entry)),
  }
}

export function remapOpFolderId(op: WorkbenchLayoutOp, from: string, to: string): WorkbenchLayoutOp {
  if (from === to) return op
  const fromSlot = folderSlot(from)
  const toSlot = folderSlot(to)
  const remapRef = (ref: string): string => (
    ref === fromSlot ? toSlot : ref.startsWith(`folder:`) && ref.slice('folder:'.length) === from ? toSlot : ref
  )
  switch (op.type) {
    case 'move_key': {
      if (op.target.kind === 'folder' && op.target.folderId === from) {
        return { ...op, target: { kind: 'folder', folderId: to } }
      }
      const placement = op.placement
      if ((placement.kind === 'before' || placement.kind === 'after') && placement.ref === fromSlot) {
        return { ...op, placement: { ...placement, ref: toSlot } }
      }
      if (op.target.kind === 'root' && placement.kind !== 'first' && placement.kind !== 'last') {
        return { ...op, placement: { ...placement, ref: remapRef(placement.ref) } }
      }
      return op
    }
    case 'move_folder': {
      const nextFolderId = op.folderId === from ? to : op.folderId
      const placement = op.placement
      let nextPlacement = placement
      if ((placement.kind === 'before' || placement.kind === 'after') && placement.ref === fromSlot) {
        nextPlacement = { ...placement, ref: toSlot }
      }
      if (nextFolderId === op.folderId && nextPlacement === op.placement) return op
      return { ...op, folderId: nextFolderId, placement: nextPlacement }
    }
    case 'rename_folder':
    case 'set_folder_icon':
    case 'delete_folder':
    case 'set_folder_members':
      return op.folderId === from ? { ...op, folderId: to } : op
    case 'create_folder':
      return op
  }
}

/** Known keys appended to root by the sidebar's client-side reconcile step. */
export function unplacedKnownKeys(
  layout: BotFolderLayout,
  knownKeys: readonly string[],
): string[] {
  const placed = new Set<string>()
  for (const entry of layout.root) {
    if (!isFolderSlot(entry)) placed.add(entry)
  }
  for (const folder of layout.folders) {
    for (const key of folder.keys) placed.add(key)
  }
  const missing: string[] = []
  for (const key of knownKeys) {
    if (key === '' || isFolderSlot(key) || placed.has(key)) continue
    placed.add(key)
    missing.push(key)
  }
  return missing
}

/** Ops that change root ordering/slots depend on client-reconciled unplaced rows. */
export function needsUnplacedMaterialization(op: WorkbenchLayoutOp): boolean {
  switch (op.type) {
    case 'move_key':
      return op.target.kind === 'root'
    case 'move_folder':
    case 'create_folder':
    case 'set_folder_members':
      return true
    default:
      return false
  }
}

function locateTarget(
  layout: BotFolderLayout,
  targetKey: string,
): { kind: 'folder'; folderId: string } | { kind: 'root' } | null {
  if (isFolderSlot(targetKey)) {
    return layout.root.includes(targetKey) ? { kind: 'root' } : null
  }
  const folder = folderContainingKey(layout, targetKey)
  if (folder !== undefined) return { kind: 'folder', folderId: folder.id }
  return layout.root.includes(targetKey) ? { kind: 'root' } : null
}

function placementBeforeAfter(ref: string, after: boolean) {
  return after ? { kind: 'after' as const, ref } : { kind: 'before' as const, ref }
}

export function opForCreateFolder(input: {
  name: string
  icon?: string
  keys: readonly string[]
}): CreateFolderLayoutOp {
  const op: CreateFolderLayoutOp = {
    type: 'create_folder',
    name: input.name.trim(),
    keys: [...input.keys],
  }
  if (input.icon !== undefined && input.icon !== '') op.icon = input.icon
  return op
}

export function opForRenameFolder(folderId: string, name: string): RenameFolderLayoutOp {
  return { type: 'rename_folder', folderId, name: name.trim() }
}

export function opForSetFolderIcon(folderId: string, icon: string | undefined): SetFolderIconLayoutOp {
  const op: SetFolderIconLayoutOp = { type: 'set_folder_icon', folderId }
  if (icon !== undefined && icon !== '') op.icon = icon
  return op
}

export function opForDeleteFolder(folderId: string): DeleteFolderLayoutOp {
  return { type: 'delete_folder', folderId }
}

export function opForSetFolderMembers(folderId: string, keys: readonly string[]): SetFolderMembersLayoutOp {
  return { type: 'set_folder_members', folderId, keys: [...keys] }
}

export function opForMoveKeyToFolder(
  layout: BotFolderLayout,
  key: string,
  folderId: string | null,
): MoveKeyLayoutOp | null {
  if (key === '' || isFolderSlot(key)) return null
  if (folderId === null) {
    if (folderContainingKey(layout, key) === undefined) return null
    return { type: 'move_key', key, target: { kind: 'root' }, placement: { kind: 'last' } }
  }
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined || folder.keys.includes(key)) return null
  return {
    type: 'move_key',
    key,
    target: { kind: 'folder', folderId },
    placement: { kind: 'last' },
  }
}

export function opForKeyUpDown(
  layout: BotFolderLayout,
  key: string,
  direction: -1 | 1,
  isVisible: (key: string) => boolean,
): MoveKeyLayoutOp | null {
  if (key === '' || isFolderSlot(key)) return null
  const folder = folderContainingKey(layout, key)
  if (folder !== undefined) {
    const visible = folder.keys.filter(isVisible)
    const index = visible.indexOf(key)
    if (index === -1) return null
    const neighbor = visible[index + direction]
    if (neighbor === undefined) return null
    return {
      type: 'move_key',
      key,
      target: { kind: 'folder', folderId: folder.id },
      placement: placementBeforeAfter(neighbor, direction === 1),
    }
  }
  const rootIndex = layout.root.indexOf(key)
  if (rootIndex === -1) return null
  const visibleRoot = layout.root.filter((entry) => isFolderSlot(entry) || isVisible(entry))
  const visibleIndex = visibleRoot.indexOf(key)
  if (visibleIndex === -1) return null
  const neighbor = visibleRoot[visibleIndex + direction]
  if (neighbor === undefined) return null
  return {
    type: 'move_key',
    key,
    target: { kind: 'root' },
    placement: placementBeforeAfter(neighbor, direction === 1),
  }
}

export function opForFolderUpDown(
  layout: BotFolderLayout,
  folderId: string,
  direction: -1 | 1,
  isVisible: (key: string) => boolean,
): MoveFolderLayoutOp | null {
  if (!layout.folders.some((folder) => folder.id === folderId)) return null
  const slot = folderSlot(folderId)
  if (!layout.root.includes(slot)) return null
  const visibleRoot = layout.root.filter((entry) => isFolderSlot(entry) || isVisible(entry))
  const index = visibleRoot.indexOf(slot)
  if (index === -1) return null
  const neighbor = visibleRoot[index + direction]
  if (neighbor === undefined) return null
  return {
    type: 'move_folder',
    folderId,
    placement: placementBeforeAfter(neighbor, direction === 1),
  }
}

export function opForDrop(
  layout: BotFolderLayout,
  source: BotFolderDragSource,
  target: BotFolderDropTarget,
): WorkbenchLayoutOp | null {
  if (source.kind === 'folder') {
    if (!layout.folders.some((folder) => folder.id === source.folderId)) return null
    switch (target.kind) {
      case 'folder-band': {
        if (target.folderId === source.folderId) return null
        if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
        return {
          type: 'move_folder',
          folderId: source.folderId,
          placement: placementBeforeAfter(folderSlot(target.folderId), target.position === 'after'),
        }
      }
      case 'folder-into':
        return null
      case 'row-band': {
        if (locateTarget(layout, target.key)?.kind === 'folder') return null
        return {
          type: 'move_folder',
          folderId: source.folderId,
          placement: placementBeforeAfter(target.key, target.position === 'after'),
        }
      }
      case 'root-end':
        return { type: 'move_folder', folderId: source.folderId, placement: { kind: 'last' } }
    }
  }

  if (source.key === '' || isFolderSlot(source.key)) return null
  switch (target.kind) {
    case 'folder-band': {
      if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
      return {
        type: 'move_key',
        key: source.key,
        target: { kind: 'root' },
        placement: placementBeforeAfter(folderSlot(target.folderId), target.position === 'after'),
      }
    }
    case 'folder-into': {
      if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
      if (folderContainingKey(layout, source.key)?.id === target.folderId) return null
      return {
        type: 'move_key',
        key: source.key,
        target: { kind: 'folder', folderId: target.folderId },
        placement: { kind: 'last' },
      }
    }
    case 'row-band': {
      if (target.key === source.key) return null
      const located = locateTarget(layout, target.key)
      if (located === null) return null
      return {
        type: 'move_key',
        key: source.key,
        target: located.kind === 'folder'
          ? { kind: 'folder', folderId: located.folderId }
          : { kind: 'root' },
        placement: placementBeforeAfter(target.key, target.position === 'after'),
      }
    }
    case 'root-end':
      return {
        type: 'move_key',
        key: source.key,
        target: { kind: 'root' },
        placement: { kind: 'last' },
      }
  }
}

// ------------------------------------------------- persisted pending ops

/**
 * Unconfirmed layout ops are persisted one key per op under this prefix so
 * multiple desktop windows can enqueue/remove ops without overwriting each
 * other's queue entries.
 */
export const BOT_FOLDERS_PENDING_STORAGE_PREFIX = 'icode.web.botFolders.pending.v1:'

const PENDING_OP_VERSION = 1
const PENDING_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/

export interface PersistedPendingLayoutOp {
  version: 1
  opId: string
  op: WorkbenchLayoutOp
  tempFolderId?: string
  order: number
}

export function pendingLayoutOpStorageKey(opId: string): string {
  return `${BOT_FOLDERS_PENDING_STORAGE_PREFIX}${opId}`
}

function isPendingRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPendingId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= 200 && PENDING_ID_PATTERN.test(value)
}

function parsePendingPlacement(value: unknown): WorkbenchLayoutPlacement | null {
  if (!isPendingRecord(value)) return null
  if (value.kind === 'first' || value.kind === 'last') return { kind: value.kind }
  if (value.kind === 'before' || value.kind === 'after') {
    if (typeof value.ref !== 'string' || value.ref === '') return null
    return { kind: value.kind, ref: value.ref }
  }
  return null
}

function parsePendingTarget(value: unknown): WorkbenchLayoutTarget | null {
  if (!isPendingRecord(value)) return null
  if (value.kind === 'root') return { kind: 'root' }
  if (value.kind === 'folder' && typeof value.folderId === 'string' && value.folderId !== '') {
    return { kind: 'folder', folderId: value.folderId }
  }
  return null
}

function parsePendingKeys(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const keys: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '' || isFolderSlot(entry) || seen.has(entry)) return null
    seen.add(entry)
    keys.push(entry)
  }
  return keys
}

function parsePersistedLayoutOp(value: unknown): WorkbenchLayoutOp | null {
  if (!isPendingRecord(value)) return null
  const type = value.type
  if (typeof type !== 'string') return null
  switch (type) {
    case 'move_key': {
      if (typeof value.key !== 'string' || value.key === '' || isFolderSlot(value.key)) return null
      const target = parsePendingTarget(value.target)
      const placement = parsePendingPlacement(value.placement)
      if (target === null || placement === null) return null
      return { type: 'move_key', key: value.key, target, placement }
    }
    case 'move_folder': {
      if (typeof value.folderId !== 'string' || value.folderId === '') return null
      const placement = parsePendingPlacement(value.placement)
      if (placement === null) return null
      return { type: 'move_folder', folderId: value.folderId, placement }
    }
    case 'create_folder': {
      if (typeof value.name !== 'string' || value.name.trim() === '') return null
      if (value.icon !== undefined && typeof value.icon !== 'string') return null
      let keys: string[] | undefined
      if (value.keys !== undefined) {
        const parsed = parsePendingKeys(value.keys)
        if (parsed === null) return null
        keys = parsed
      }
      return {
        type: 'create_folder',
        name: value.name,
        ...(value.icon !== undefined ? { icon: value.icon } : {}),
        ...(keys !== undefined ? { keys } : {}),
      }
    }
    case 'rename_folder': {
      if (typeof value.folderId !== 'string' || value.folderId === '') return null
      if (typeof value.name !== 'string' || value.name.trim() === '') return null
      return { type: 'rename_folder', folderId: value.folderId, name: value.name }
    }
    case 'set_folder_icon': {
      if (typeof value.folderId !== 'string' || value.folderId === '') return null
      if (value.icon !== undefined && typeof value.icon !== 'string') return null
      return {
        type: 'set_folder_icon',
        folderId: value.folderId,
        ...(value.icon !== undefined ? { icon: value.icon } : {}),
      }
    }
    case 'delete_folder': {
      if (typeof value.folderId !== 'string' || value.folderId === '') return null
      return { type: 'delete_folder', folderId: value.folderId }
    }
    case 'set_folder_members': {
      if (typeof value.folderId !== 'string' || value.folderId === '') return null
      const keys = parsePendingKeys(value.keys)
      if (keys === null) return null
      return { type: 'set_folder_members', folderId: value.folderId, keys }
    }
    default:
      return null
  }
}

export function parsePendingLayoutOp(raw: string | null): PersistedPendingLayoutOp | null {
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPendingRecord(parsed)) return null
  if (parsed.version !== PENDING_OP_VERSION) return null
  if (!isPendingId(parsed.opId)) return null
  if (typeof parsed.order !== 'number' || !Number.isFinite(parsed.order) || parsed.order < 0) return null
  if (parsed.tempFolderId !== undefined && !isPendingId(parsed.tempFolderId)) return null
  if (!isPendingRecord(parsed.op)) return null
  if (parsed.op.opId !== undefined && parsed.op.opId !== parsed.opId) return null
  const op = parsePersistedLayoutOp(parsed.op)
  if (op === null) return null
  return {
    version: 1,
    opId: parsed.opId,
    op: { ...op, opId: parsed.opId },
    ...(parsed.tempFolderId !== undefined ? { tempFolderId: parsed.tempFolderId } : {}),
    order: parsed.order,
  }
}

export function serializePendingLayoutOp(entry: {
  opId: string
  op: WorkbenchLayoutOp
  tempFolderId?: string
  order: number
}): string {
  const payload: PersistedPendingLayoutOp = {
    version: 1,
    opId: entry.opId,
    op: { ...entry.op, opId: entry.opId },
    ...(entry.tempFolderId !== undefined ? { tempFolderId: entry.tempFolderId } : {}),
    order: entry.order,
  }
  return JSON.stringify(payload)
}

// ------------------------------------------------- local op replay for display

function cloneLocalLayout(layout: BotFolderLayout): BotFolderLayout {
  return {
    version: 1,
    folders: layout.folders.map((folder) => ({ ...folder, keys: [...folder.keys] })),
    root: [...layout.root],
  }
}

export interface LocalLayoutOpOptions {
  tempFolderId?: string
  folded?: ReadonlyMap<string, boolean>
}

/**
 * Replays an unconfirmed server op onto a layout for display (for example after
 * another window rewrites the cached layout). Mirrors the server op semantics
 * and leaves the layout unchanged when the op no longer applies.
 */
export function applyLayoutOpLocally(
  layout: BotFolderLayout,
  op: WorkbenchLayoutOp,
  options: LocalLayoutOpOptions = {},
): BotFolderLayout {
  const next = cloneLocalLayout(layout)
  const placementOf = (): { kind: 'first' | 'last' } | { kind: 'before' | 'after'; ref: string } | null => {
    if (op.type !== 'move_key' && op.type !== 'move_folder') return null
    return op.placement
  }
  const insertAt = (entries: string[], index: number, value: string): string[] => {
    const result = [...entries]
    result.splice(Math.max(0, Math.min(index, result.length)), 0, value)
    return result
  }
  const placementIndex = (
    entries: string[],
    placement: { kind: 'first' } | { kind: 'last' } | { kind: 'before'; ref: string } | { kind: 'after'; ref: string },
  ): number | null => {
    if (placement.kind === 'first') return 0
    if (placement.kind === 'last') return entries.length
    const index = entries.indexOf(placement.ref)
    if (index === -1) return null
    return index + (placement.kind === 'after' ? 1 : 0)
  }
  switch (op.type) {
    case 'move_key': {
      if (op.key === '' || isFolderSlot(op.key) || op.key === undefined) return layout
      const placement = placementOf()
      if (placement === null) return layout
      const target = op.target
      if (target.kind === 'folder') {
        const targetIndex = next.folders.findIndex((folder) => folder.id === target.folderId)
        if (targetIndex === -1) return layout
        const withoutKey = cloneLocalLayout(next)
        withoutKey.folders = withoutKey.folders.map((folder) => ({
          ...folder,
          keys: folder.keys.filter((entry) => entry !== op.key),
        }))
        withoutKey.root = withoutKey.root.filter((entry) => entry !== op.key)
        const folder = withoutKey.folders[targetIndex]!
        const index = placementIndex(folder.keys, placement)
        if (index === null) return layout
        folder.keys = insertAt(folder.keys, index, op.key)
        return withoutKey
      }
      const withoutKey = cloneLocalLayout(next)
      for (const folder of withoutKey.folders) {
        folder.keys = folder.keys.filter((entry) => entry !== op.key)
      }
      withoutKey.root = withoutKey.root.filter((entry) => entry !== op.key)
      const index = placementIndex(withoutKey.root, placement)
      if (index === null) return layout
      withoutKey.root = insertAt(withoutKey.root, index, op.key)
      return withoutKey
    }
    case 'move_folder': {
      const folder = next.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) return layout
      const placement = placementOf()
      if (placement === null) return layout
      const slot = folderSlot(op.folderId)
      if (!next.root.includes(slot)) return layout
      const rest = next.root.filter((entry) => entry !== slot)
      const index = placementIndex(rest, placement)
      if (index === null) return layout
      next.root = insertAt(rest, index, slot)
      return next
    }
    case 'create_folder': {
      const name = op.name.trim()
      if (name === '') return layout
      const normalized = name.normalize('NFKC').toLowerCase()
      if (next.folders.some((entry) => entry.name.trim().normalize('NFKC').toLowerCase() === normalized)) {
        return layout
      }
      const keys = op.keys ?? []
      for (const key of keys) {
        if (key === '' || isFolderSlot(key)) return layout
        if (next.folders.some((entry) => entry.keys.includes(key))) return layout
      }
      const baseId = options.tempFolderId ?? `fld_local_${op.opId ?? 'op'}`
      let id = baseId
      for (let suffix = 2; next.folders.some((entry) => entry.id === id); suffix += 1) {
        id = `${baseId}_${suffix}`
      }
      const folded = options.folded?.get(id) ?? options.folded?.get(baseId) ?? false
      next.folders.push({
        id, name,
        ...(op.icon !== undefined && op.icon !== '' ? { icon: op.icon } : {}),
        folded,
        keys: [...keys],
      })
      const taken = new Set(keys)
      next.root = next.root.filter((entry) => !taken.has(entry))
      next.root.push(folderSlot(id))
      return next
    }
    case 'rename_folder': {
      const folder = next.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) return layout
      const name = op.name.trim()
      if (name === '') return layout
      const normalized = name.normalize('NFKC').toLowerCase()
      if (next.folders.some((entry) => (
        entry.id !== folder.id && entry.name.trim().normalize('NFKC').toLowerCase() === normalized
      ))) return layout
      folder.name = name
      return next
    }
    case 'set_folder_icon': {
      const folder = next.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) return layout
      if (op.icon !== undefined && op.icon !== '') folder.icon = op.icon
      else delete folder.icon
      return next
    }
    case 'delete_folder': {
      const index = next.folders.findIndex((entry) => entry.id === op.folderId)
      if (index === -1) return layout
      const folder = next.folders[index]!
      const slot = folderSlot(folder.id)
      const slotIndex = next.root.indexOf(slot)
      if (slotIndex === -1) next.root.push(...folder.keys)
      else next.root.splice(slotIndex, 1, ...folder.keys)
      next.folders.splice(index, 1)
      return next
    }
    case 'set_folder_members': {
      const folder = next.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) return layout
      const keys: string[] = []
      const seen = new Set<string>()
      for (const key of op.keys) {
        if (key === '' || isFolderSlot(key) || seen.has(key)) continue
        if (next.folders.some((entry) => entry.id !== folder.id && entry.keys.includes(key))) continue
        seen.add(key)
        keys.push(key)
      }
      const current = folder.keys
      const nextSet = new Set(keys)
      const currentSet = new Set(current)
      const removed = current.filter((key) => !nextSet.has(key))
      const added = new Set(keys.filter((key) => !currentSet.has(key)))
      folder.keys = keys
      next.root = next.root.filter((entry) => !added.has(entry))
      next.root.push(...removed)
      return next
    }
  }
}
