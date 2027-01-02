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
