import { describe, expect, it } from 'vitest'
import {
  folderSlot,
  groupRoomKey,
  validateLayout,
  type BotFolderLayout,
} from './bot-folders'
import {
  foldedByFolderId,
  mergeServerLayout,
  opForCreateFolder,
  opForDeleteFolder,
  opForDrop,
  opForFolderUpDown,
  opForKeyUpDown,
  opForMoveKeyToFolder,
  opForRenameFolder,
  opForSetFolderIcon,
  opForSetFolderMembers,
  remapFolderId,
  remapOpFolderId,
  toServerLayout,
  unplacedKnownKeys,
} from './bot-folder-ops'

const BOT_A = 'h1:bot_a'
const BOT_B = 'h1:bot_b'
const BOT_C = 'h1:bot_c'
const ROOM = groupRoomKey({ hostId: 'h1', id: 'grp_1' })

function folder(id: string, name: string, keys: string[] = [], folded = false, icon?: string) {
  return { id, name, ...(icon === undefined ? {} : { icon }), folded, keys }
}

function layout(overrides: Partial<BotFolderLayout> = {}): BotFolderLayout {
  return { version: 1, folders: [], root: [], ...overrides }
}

describe('bot folder server layout conversion', () => {
  it('strips folded on the way to the server and restores local folded on the way back', () => {
    const local = layout({
      folders: [
        folder('f1', 'Product', [BOT_A], true, '🚀'),
        folder('f2', 'Ops', [BOT_B], false),
      ],
      root: [folderSlot('f1'), BOT_C, folderSlot('f2'), ROOM],
    })
    const server = toServerLayout(local)
    expect(JSON.stringify(server)).not.toContain('folded')
    expect(server.folders[0]).toEqual({ id: 'f1', name: 'Product', icon: '🚀', keys: [BOT_A] })
    expect(mergeServerLayout(server, foldedByFolderId(local))).toEqual(local)

    const merged = mergeServerLayout({
      ...server,
      folders: [
        ...server.folders,
        { id: 'f3', name: 'New', keys: [] },
      ],
      root: [...server.root, folderSlot('f3')],
    }, new Map([['f1', true], ['f3', true]]))
    expect(merged?.folders.find((entry) => entry.id === 'f1')?.folded).toBe(true)
    expect(merged?.folders.find((entry) => entry.id === 'f2')?.folded).toBe(false)
    expect(merged?.folders.find((entry) => entry.id === 'f3')?.folded).toBe(true)
    expect(mergeServerLayout({ version: 1, folders: [], root: ['folder:missing'] }, new Map())).toBeNull()
  })

  it('remaps optimistic folder ids in layouts and queued ops', () => {
    const local = layout({
      folders: [folder('fld_tmp', 'Temp', [BOT_A], true)],
      root: ['folder:fld_tmp', BOT_B],
    })
    const remapped = remapFolderId(local, 'fld_tmp', 'fld_srv')
    expect(remapped.folders[0]).toMatchObject({ id: 'fld_srv', folded: true })
    expect(remapped.root).toEqual(['folder:fld_srv', BOT_B])
    expect(validateLayout(remapped)).toEqual(remapped)

    expect(remapOpFolderId({
      type: 'move_key', key: BOT_A,
      target: { kind: 'folder', folderId: 'fld_tmp' },
      placement: { kind: 'last' },
    }, 'fld_tmp', 'fld_srv')).toEqual({
      type: 'move_key', key: BOT_A,
      target: { kind: 'folder', folderId: 'fld_srv' },
      placement: { kind: 'last' },
    })
    expect(remapOpFolderId({
      type: 'move_folder', folderId: 'fld_tmp',
      placement: { kind: 'after', ref: 'folder:fld_tmp' },
    }, 'fld_tmp', 'fld_srv')).toEqual({
      type: 'move_folder', folderId: 'fld_srv',
      placement: { kind: 'after', ref: 'folder:fld_srv' },
    })
    expect(remapOpFolderId({
      type: 'delete_folder', folderId: 'fld_tmp',
    }, 'fld_tmp', 'fld_srv')).toEqual({ type: 'delete_folder', folderId: 'fld_srv' })
  })

  it('reports unplaced known keys in natural order', () => {
    const current = layout({
      folders: [folder('f1', 'A', [BOT_A])],
      root: ['folder:f1', BOT_C],
    })
    expect(unplacedKnownKeys(current, [BOT_A, BOT_B, BOT_C, ROOM, BOT_B])).toEqual([BOT_B, ROOM])
  })
})

describe('bot folder op mapping matches sidebar mutations', () => {
  it('maps drag drops for keys and folders', () => {
    const base = layout({
      folders: [folder('f1', 'Product', [BOT_A, BOT_B]), folder('f2', 'Ops', [])],
      root: [folderSlot('f1'), BOT_C, folderSlot('f2'), ROOM],
    })
    expect(opForDrop(base, { kind: 'key', key: BOT_C }, { kind: 'folder-into', folderId: 'f1' })).toEqual({
      type: 'move_key', key: BOT_C,
      target: { kind: 'folder', folderId: 'f1' },
      placement: { kind: 'last' },
    })
    expect(opForDrop(base, { kind: 'key', key: BOT_A }, { kind: 'row-band', key: BOT_B, position: 'before' })).toEqual({
      type: 'move_key', key: BOT_A,
      target: { kind: 'folder', folderId: 'f1' },
      placement: { kind: 'before', ref: BOT_B },
    })
    expect(opForDrop(base, { kind: 'key', key: BOT_B }, { kind: 'row-band', key: BOT_C, position: 'after' })).toEqual({
      type: 'move_key', key: BOT_B,
      target: { kind: 'root' },
      placement: { kind: 'after', ref: BOT_C },
    })
    expect(opForDrop(base, { kind: 'key', key: BOT_A }, { kind: 'folder-band', folderId: 'f2', position: 'before' })).toEqual({
      type: 'move_key', key: BOT_A,
      target: { kind: 'root' },
      placement: { kind: 'before', ref: folderSlot('f2') },
    })
    expect(opForDrop(base, { kind: 'key', key: BOT_A }, { kind: 'root-end' })).toEqual({
      type: 'move_key', key: BOT_A,
      target: { kind: 'root' },
      placement: { kind: 'last' },
    })
    expect(opForDrop(base, { kind: 'folder', folderId: 'f2' }, { kind: 'folder-band', folderId: 'f1', position: 'after' })).toEqual({
      type: 'move_folder', folderId: 'f2',
      placement: { kind: 'after', ref: folderSlot('f1') },
    })
    expect(opForDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'row-band', key: ROOM, position: 'after' })).toEqual({
      type: 'move_folder', folderId: 'f1',
      placement: { kind: 'after', ref: ROOM },
    })
    expect(opForDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'root-end' })).toEqual({
      type: 'move_folder', folderId: 'f1',
      placement: { kind: 'last' },
    })
    // Inert targets: nesting folders and dropping a folder onto a folder middle.
    expect(opForDrop(base, { kind: 'folder', folderId: 'f2' }, { kind: 'folder-into', folderId: 'f1' })).toBeNull()
    expect(opForDrop(base, { kind: 'key', key: BOT_A }, { kind: 'folder-into', folderId: 'f1' })).toBeNull()
    expect(opForDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'row-band', key: BOT_B, position: 'after' })).toBeNull()
    expect(opForDrop(base, { kind: 'key', key: BOT_C }, { kind: 'row-band', key: BOT_C, position: 'before' })).toBeNull()
  })

  it('maps menu moves, up/down, move-to-folder, and folder operations', () => {
    const base = layout({
      folders: [folder('f1', 'Product', [BOT_A, BOT_B])],
      root: [folderSlot('f1'), BOT_C, ROOM],
    })
    const isVisible = (key: string) => [BOT_A, BOT_B, BOT_C, ROOM].includes(key)
    expect(opForKeyUpDown(base, BOT_B, -1, isVisible)).toEqual({
      type: 'move_key', key: BOT_B,
      target: { kind: 'folder', folderId: 'f1' },
      placement: { kind: 'before', ref: BOT_A },
    })
    expect(opForKeyUpDown(base, BOT_C, 1, isVisible)).toEqual({
      type: 'move_key', key: BOT_C,
      target: { kind: 'root' },
      placement: { kind: 'after', ref: ROOM },
    })
    expect(opForKeyUpDown(base, ROOM, 1, isVisible)).toBeNull()
    expect(opForFolderUpDown(base, 'f1', 1, isVisible)).toEqual({
      type: 'move_folder', folderId: 'f1',
      placement: { kind: 'after', ref: BOT_C },
    })
    expect(opForFolderUpDown(base, 'f1', -1, isVisible)).toBeNull()

    expect(opForMoveKeyToFolder(base, BOT_C, 'f1')).toEqual({
      type: 'move_key', key: BOT_C,
      target: { kind: 'folder', folderId: 'f1' },
      placement: { kind: 'last' },
    })
    expect(opForMoveKeyToFolder(base, BOT_A, null)).toEqual({
      type: 'move_key', key: BOT_A,
      target: { kind: 'root' },
      placement: { kind: 'last' },
    })
    expect(opForMoveKeyToFolder(base, BOT_C, null)).toBeNull()
    expect(opForMoveKeyToFolder(base, BOT_A, 'f1')).toBeNull()

    expect(opForCreateFolder({ name: '  Product Core ', icon: '🚀', keys: [BOT_C] })).toEqual({
      type: 'create_folder', name: 'Product Core', icon: '🚀', keys: [BOT_C],
    })
    expect(opForCreateFolder({ name: 'Plain', keys: [] })).toEqual({
      type: 'create_folder', name: 'Plain', keys: [],
    })
    expect(opForRenameFolder('f1', '  New Name ')).toEqual({
      type: 'rename_folder', folderId: 'f1', name: 'New Name',
    })
    expect(opForSetFolderIcon('f1', '🧪')).toEqual({
      type: 'set_folder_icon', folderId: 'f1', icon: '🧪',
    })
    expect(opForSetFolderIcon('f1', undefined)).toEqual({
      type: 'set_folder_icon', folderId: 'f1',
    })
    expect(opForDeleteFolder('f1')).toEqual({ type: 'delete_folder', folderId: 'f1' })
    expect(opForSetFolderMembers('f1', [BOT_A, BOT_C])).toEqual({
      type: 'set_folder_members', folderId: 'f1', keys: [BOT_A, BOT_C],
    })
  })
})
