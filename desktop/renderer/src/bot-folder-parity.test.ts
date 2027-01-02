import { describe, expect, it } from 'vitest'
import type {
  WorkbenchLayoutDocument,
  WorkbenchLayoutOp,
} from '@shared/client/types/workbench-layout'
import {
  applyFolderDrop,
  createFolder,
  deleteFolder,
  folderSlot,
  moveFolderUpDown,
  moveKeyToFolder,
  moveKeyUpDown,
  renameFolder,
  setFolderIcon,
  setFolderMembers,
  type BotFolderLayout,
} from './bot-folders'
import {
  opForCreateFolder,
  opForDeleteFolder,
  opForDrop,
  opForFolderUpDown,
  opForKeyUpDown,
  opForMoveKeyToFolder,
  opForRenameFolder,
  opForSetFolderIcon,
  opForSetFolderMembers,
  toServerLayout,
} from './bot-folder-ops'

/** Mirrors the authoritative `icode-api` op semantics for parity vectors. */
function applyServerOp(
  document: WorkbenchLayoutDocument,
  op: WorkbenchLayoutOp,
  newFolderID: () => string,
): WorkbenchLayoutDocument {
  const layout = JSON.parse(JSON.stringify(document)) as WorkbenchLayoutDocument
  const insertAt = (entries: string[], index: number, value: string): string[] => {
    const next = [...entries]
    next.splice(index, 0, value)
    return next
  }
  const removeKey = (key: string): void => {
    for (const folder of layout.folders) {
      folder.keys = folder.keys.filter((entry) => entry !== key)
    }
    layout.root = layout.root.filter((entry) => entry !== key)
  }
  const placement = op.type === 'move_key' || op.type === 'move_folder' ? op.placement : null
  switch (op.type) {
    case 'move_key': {
      removeKey(op.key)
      const target = op.target
      if (target.kind === 'folder') {
        const folder = layout.folders.find((entry) => entry.id === target.folderId)
        if (folder === undefined) throw new Error('folder not found')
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
      const normalized = name.normalize('NFKC').toLowerCase()
      if (layout.folders.some((entry) => entry.name.trim().normalize('NFKC').toLowerCase() === normalized)) {
        throw new Error('duplicate folder name')
      }
      const keys = op.keys ?? []
      for (const key of keys) {
        if (layout.folders.some((folder) => folder.keys.includes(key))) {
          throw new Error('key already in another folder')
        }
      }
      const id = newFolderID()
      layout.folders.push({
        id, name, ...(op.icon ? { icon: op.icon } : {}), keys: [...keys],
      })
      layout.root = layout.root.filter((entry) => !keys.includes(entry))
      layout.root.push(folderSlot(id))
      return layout
    }
    case 'rename_folder': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) throw new Error('folder not found')
      folder.name = op.name.trim()
      return layout
    }
    case 'set_folder_icon': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (folder === undefined) throw new Error('folder not found')
      if (op.icon) folder.icon = op.icon
      else delete folder.icon
      return layout
    }
    case 'delete_folder': {
      const index = layout.folders.findIndex((entry) => entry.id === op.folderId)
      if (index === -1) throw new Error('folder not found')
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
      if (folder === undefined) throw new Error('folder not found')
      for (const key of op.keys) {
        if (layout.folders.some((entry) => entry.id !== folder.id && entry.keys.includes(key))) {
          throw new Error('key already in another folder')
        }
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

const BOT_A = 'h1:bot_a'
const BOT_B = 'h1:bot_b'
const BOT_C = 'h1:bot_c'
const ROOM = 'group:h1:grp_1'
const UNKNOWN = 'h_offline:bot_x'

function base(): BotFolderLayout {
  return {
    version: 1,
    folders: [
      { id: 'f1', name: 'Product', icon: '🚀', folded: false, keys: [BOT_A, ROOM] },
      { id: 'f2', name: 'Ops', folded: true, keys: [BOT_B] },
    ],
    root: [folderSlot('f1'), BOT_C, UNKNOWN, folderSlot('f2')],
  }
}

function expectParity(
  before: BotFolderLayout,
  op: WorkbenchLayoutOp,
  after: BotFolderLayout,
  label: string,
  newID = 'fld_new',
): void {
  const server = applyServerOp(toServerLayout(before), op, () => newID)
  expect(server, label).toEqual(toServerLayout(after))
}

describe('server op semantics match bot-folders pure mutations', () => {
  it('matches move in/out/adjacent/last and folder reorder vectors', () => {
    const layout = base()
    {
      const next = applyFolderDrop(layout, { kind: 'key', key: BOT_C }, { kind: 'folder-into', folderId: 'f1' })!
      expectParity(layout, opForDrop(layout, { kind: 'key', key: BOT_C }, { kind: 'folder-into', folderId: 'f1' })!, next, 'move into folder')
    }
    {
      const next = applyFolderDrop(layout, { kind: 'key', key: BOT_A }, { kind: 'row-band', key: ROOM, position: 'after' })!
      expectParity(layout, opForDrop(layout, { kind: 'key', key: BOT_A }, { kind: 'row-band', key: ROOM, position: 'after' })!, next, 'adjacent within folder')
    }
    {
      const next = applyFolderDrop(layout, { kind: 'key', key: BOT_B }, { kind: 'row-band', key: BOT_C, position: 'before' })!
      expectParity(layout, opForDrop(layout, { kind: 'key', key: BOT_B }, { kind: 'row-band', key: BOT_C, position: 'before' })!, next, 'move out adjacent root')
    }
    {
      const next = moveKeyToFolder(layout, BOT_A, null)
      expectParity(layout, opForMoveKeyToFolder(layout, BOT_A, null)!, next, 'move out to root last')
    }
    {
      const next = applyFolderDrop(layout, { kind: 'key', key: BOT_C }, { kind: 'root-end' })!
      expectParity(layout, opForDrop(layout, { kind: 'key', key: BOT_C }, { kind: 'root-end' })!, next, 'root end')
    }
    {
      const next = applyFolderDrop(layout, { kind: 'folder', folderId: 'f2' }, { kind: 'folder-band', folderId: 'f1', position: 'before' })!
      expectParity(layout, opForDrop(layout, { kind: 'folder', folderId: 'f2' }, { kind: 'folder-band', folderId: 'f1', position: 'before' })!, next, 'folder reorder')
    }
    {
      const next = applyFolderDrop(layout, { kind: 'folder', folderId: 'f1' }, { kind: 'root-end' })!
      expectParity(layout, opForDrop(layout, { kind: 'folder', folderId: 'f1' }, { kind: 'root-end' })!, next, 'folder root end')
    }
    {
      const next = moveKeyToFolder(layout, BOT_B, 'f1')
      expectParity(layout, opForMoveKeyToFolder(layout, BOT_B, 'f1')!, next, 'move between folders')
    }
  })

  it('matches up/down and folder create/rename/icon/delete/set-members vectors', () => {
    const layout = base()
    const visible = (key: string) => key !== UNKNOWN
    {
      // Hidden rows affect exact array-swap positions, so compare visible order
      // without an unresolved row sitting between the swapped neighbors.
      const clean: BotFolderLayout = { ...layout, root: layout.root.filter((entry) => entry !== UNKNOWN) }
      const next = moveKeyUpDown(clean, BOT_C, 1, visible)
      expectParity(clean, opForKeyUpDown(clean, BOT_C, 1, visible)!, next, 'key down')
    }
    {
      const next = moveFolderUpDown(layout, 'f1', 1, visible)
      expectParity(layout, opForFolderUpDown(layout, 'f1', 1, visible)!, next, 'folder down')
    }
    {
      const input = { name: '  Release  ', icon: '📦', keys: [BOT_C] }
      const next = createFolder(layout, { id: 'fld_new', ...input })
      expectParity(layout, opForCreateFolder(input), next, 'create folder', 'fld_new')
    }
    {
      const next = renameFolder(layout, 'f2', '  Platform ')
      expectParity(layout, opForRenameFolder('f2', '  Platform '), next, 'rename')
    }
    {
      const next = setFolderIcon(layout, 'f1', undefined)
      expectParity(layout, opForSetFolderIcon('f1', undefined), next, 'clear icon')
    }
    {
      const next = setFolderMembers(layout, 'f1', [ROOM, BOT_C, BOT_A])
      expectParity(layout, opForSetFolderMembers('f1', [ROOM, BOT_C, BOT_A]), next, 'set members reorder')
    }
    {
      const next = setFolderMembers(layout, 'f1', [ROOM])
      expectParity(layout, opForSetFolderMembers('f1', [ROOM]), next, 'remove member to root end')
    }
    {
      const next = deleteFolder(layout, 'f1')
      expectParity(layout, opForDeleteFolder('f1'), next, 'delete folder expands in place')
      expect(next.root).toEqual([BOT_A, ROOM, BOT_C, UNKNOWN, folderSlot('f2')])
    }
    // Unknown/offline keys are preserved through every operation vector.
    for (const op of [
      opForRenameFolder('f2', 'Ops 2'),
      opForSetFolderIcon('f2', '🧪'),
      opForSetFolderMembers('f2', [BOT_B, BOT_C]),
    ]) {
      const server = applyServerOp(toServerLayout(layout), op, () => 'fld_unused')
      expect(server.root).toContain(UNKNOWN)
      expect(server.folders.find((folder) => folder.id === 'f1')?.keys).toContain(ROOM)
    }
  })
})
