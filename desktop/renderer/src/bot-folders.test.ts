import { describe, expect, it } from 'vitest'
import {
  BOT_FOLDERS_INVALID_KEY,
  BOT_FOLDERS_STORAGE_KEY,
  applyFolderDrop,
  autoScrollDelta,
  classifyFolderDropBand,
  classifyRowDropBand,
  createFolder,
  deleteFolder,
  dropKeyAdjacent,
  emptyLayout,
  folderAggregate,
  folderContainingGroupId,
  folderContainingKey,
  folderIdFromSlot,
  folderNameError,
  folderSlot,
  groupRoomKey,
  moveFolderAdjacent,
  moveFolderToRootEnd,
  moveFolderUpDown,
  moveKeyToFolder,
  moveKeyToRootEnd,
  moveKeyUpDown,
  parseStoredLayout,
  readStoredLayout,
  reconcileLayout,
  removeMember,
  renameFolder,
  serializeLayout,
  setFolderFolded,
  setFolderIcon,
  setFolderMembers,
  validateLayout,
  writeStoredLayout,
  type BotFolderLayout,
  type LayoutStorage,
} from './bot-folders'

const BOT_A = 'hst_local:bot_a'
const BOT_B = 'hst_local:bot_b'
const BOT_C = 'hst_local:bot_c'
const ROOM_1 = groupRoomKey({ hostId: 'hst_local', id: 'grp_1' })
const ROOM_2 = groupRoomKey({ hostId: 'hst_local', id: 'grp_2' })

function folder(id: string, name: string, keys: string[] = [], folded = false, icon?: string) {
  return { id, name, ...(icon === undefined ? {} : { icon }), folded, keys }
}

function layout(overrides: Partial<BotFolderLayout> = {}): BotFolderLayout {
  return { version: 1, folders: [], root: [], ...overrides }
}

class MemoryStorage implements LayoutStorage {
  readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
}

describe('bot-folders parse and validation', () => {
  it('treats a missing value as an empty valid layout', () => {
    expect(parseStoredLayout(null)).toEqual({ layout: emptyLayout(), invalid: false })
  })

  it('round-trips a valid interleaved layout', () => {
    const stored = layout({
      folders: [
        folder('f1', 'Release', [BOT_A, ROOM_1], true, '🚀'),
        folder('f2', 'Ops', [BOT_B]),
      ],
      root: [folderSlot('f1'), BOT_C, ROOM_2, folderSlot('f2')],
    })
    const parsed = parseStoredLayout(serializeLayout(stored))
    expect(parsed.invalid).toBe(false)
    expect(parsed.layout).toEqual(stored)
    expect(validateLayout(stored)).toEqual(stored)
    expect(folderIdFromSlot(folderSlot('f1'))).toBe('f1')
    expect(folderContainingKey(stored, BOT_A)?.id).toBe('f1')
    expect(folderContainingKey(stored, BOT_C)).toBeUndefined()
    expect(folderContainingGroupId(stored, 'grp_1')?.id).toBe('f1')
    expect(folderContainingGroupId(stored, 'grp_2')).toBeUndefined()
  })

  it('rejects invalid JSON and invalid structures', () => {
    expect(parseStoredLayout('{not json')).toEqual({ layout: emptyLayout(), invalid: true })
    expect(parseStoredLayout('')).toEqual({ layout: emptyLayout(), invalid: true })
    const invalidValues: unknown[] = [
      null,
      {},
      { version: 2, folders: [], root: [] },
      { version: 1, folders: {}, root: [] },
      { version: 1, folders: [], root: {} },
      // duplicate/empty folder id
      layout({ folders: [folder('f1', 'A'), folder('f1', 'B')], root: [folderSlot('f1')] }),
      layout({ folders: [folder('', 'A')], root: [folderSlot('')] }),
      // empty and duplicate names (trim + NFKC + lowercase)
      layout({ folders: [folder('f1', '   ')], root: [folderSlot('f1')] }),
      layout({
        folders: [folder('f1', 'Team'), folder('f2', ' ｔｅａｍ ')],
        root: [folderSlot('f1'), folderSlot('f2')],
      }),
      // malformed folder fields
      { version: 1, folders: [{ id: 'f1', name: 'A', folded: 'no', keys: [] }], root: [folderSlot('f1')] },
      { version: 1, folders: [{ id: 'f1', name: 'A', folded: false, keys: 'x' }], root: [folderSlot('f1')] },
      { version: 1, folders: [{ id: 'f1', name: 'A', folded: false, icon: 42, keys: [] }], root: [folderSlot('f1')] },
      // folder slot inside a folder (nesting)
      layout({ folders: [folder('f1', 'A', [folderSlot('f2')]), folder('f2', 'B')], root: [folderSlot('f1'), folderSlot('f2')] }),
      // duplicate member keys and member in two folders
      layout({ folders: [folder('f1', 'A', [BOT_A, BOT_A])], root: [folderSlot('f1')] }),
      layout({
        folders: [folder('f1', 'A', [BOT_A]), folder('f2', 'B', [BOT_A])],
        root: [folderSlot('f1'), folderSlot('f2')],
      }),
      // duplicate root entries, slot referencing an unknown folder, loose key also in a folder
      layout({ folders: [folder('f1', 'A')], root: [folderSlot('f1'), BOT_A, BOT_A] }),
      layout({ folders: [folder('f1', 'A')], root: [folderSlot('missing')] }),
      layout({ folders: [folder('f1', 'A', [BOT_A])], root: [folderSlot('f1'), BOT_A] }),
      // folder without a root slot
      layout({ folders: [folder('f1', 'A')], root: [] }),
    ]
    for (const value of invalidValues) {
      expect(validateLayout(value)).toBeNull()
    }
  })

  it('backs up invalid stored JSON to .invalid and falls back to an empty layout', () => {
    const storage = new MemoryStorage()
    storage.setItem(BOT_FOLDERS_STORAGE_KEY, '{"version":1,"folders":"oops"}')
    expect(readStoredLayout(storage)).toEqual(emptyLayout())
    expect(storage.getItem(BOT_FOLDERS_INVALID_KEY)).toBe('{"version":1,"folders":"oops"}')
    expect(storage.getItem(BOT_FOLDERS_STORAGE_KEY)).toBe(serializeLayout(emptyLayout()))
  })

  it('reads and writes a valid stored layout', () => {
    const storage = new MemoryStorage()
    const stored = layout({ folders: [folder('f1', 'Team')], root: [folderSlot('f1'), BOT_A] })
    writeStoredLayout(storage, stored)
    expect(readStoredLayout(storage)).toEqual(stored)
  })
})

describe('bot-folders layout reconciliation and constraints', () => {
  it('appends missing entries after existing root entries in default order', () => {
    const stored = layout({ folders: [folder('f1', 'Team', [BOT_A])], root: [folderSlot('f1'), BOT_C] })
    const next = reconcileLayout(stored, [BOT_A, BOT_B, BOT_C, ROOM_1, ROOM_2])
    expect(next.root).toEqual([folderSlot('f1'), BOT_C, BOT_B, ROOM_1, ROOM_2])
  })

  it('preserves unknown keys in root and folders', () => {
    const unknownRoot = 'hst_offline:bot_gone'
    const unknownMember = 'group:hst_offline:grp_gone'
    const stored = layout({
      folders: [folder('f1', 'Team', [BOT_A, unknownMember])],
      root: [unknownRoot, folderSlot('f1')],
    })
    const next = reconcileLayout(stored, [BOT_A, BOT_B])
    expect(next.root).toEqual([unknownRoot, folderSlot('f1'), BOT_B])
    expect(next.folders[0]?.keys).toEqual([BOT_A, unknownMember])
  })

  it('rejects empty and duplicate folder names with NFKC normalization', () => {
    const base = layout({ folders: [folder('f1', 'Team')], root: [folderSlot('f1')] })
    expect(folderNameError(base, '  ')).toBe('empty')
    expect(folderNameError(base, 'team')).toBe('duplicate')
    expect(folderNameError(base, ' ＴＥＡＭ ')).toBe('duplicate')
    expect(folderNameError(base, 'team', 'f1')).toBeNull()
    expect(folderNameError(base, 'Other')).toBeNull()
  })

  it('creates folders, validating names and member ownership', () => {
    const base = layout({
      folders: [folder('f1', 'Team', [BOT_A])],
      root: [folderSlot('f1'), BOT_B, BOT_C],
    })
    // duplicate name or id rejected
    expect(createFolder(base, { id: 'f2', name: ' team ', keys: [] })).toBe(base)
    expect(createFolder(base, { id: 'f1', name: 'Other', keys: [] })).toBe(base)
    expect(createFolder(base, { id: 'f2', name: '   ', keys: [] })).toBe(base)
    const next = createFolder(base, {
      id: 'f2',
      name: ' Ops ',
      icon: '🚀',
      keys: [BOT_B, BOT_A, folderSlot('f1'), BOT_B, '', ROOM_1],
    })
    expect(next.folders.map((entry) => [entry.id, entry.name, entry.icon, entry.keys])).toEqual([
      ['f1', 'Team', undefined, [BOT_A]],
      ['f2', 'Ops', '🚀', [BOT_B, ROOM_1]],
    ])
    // new folder slot is appended to the root; BOT_B left the root
    expect(next.root).toEqual([folderSlot('f1'), BOT_C, folderSlot('f2')])
  })

  it('renames, changes icons, and folds folders', () => {
    const base = layout({ folders: [folder('f1', 'Team'), folder('f2', 'Ops')], root: [folderSlot('f1'), folderSlot('f2')] })
    expect(renameFolder(base, 'f1', 'Squad').folders[0]?.name).toBe('Squad')
    expect(renameFolder(base, 'f1', 'ops')).toBe(base)
    expect(renameFolder(base, 'missing', 'X')).toBe(base)
    expect(setFolderIcon(base, 'f1', '⭐').folders[0]?.icon).toBe('⭐')
    expect(setFolderIcon(setFolderIcon(base, 'f1', '⭐'), 'f1', undefined).folders[0]?.icon).toBeUndefined()
    expect(setFolderFolded(base, 'f1', true).folders[0]?.folded).toBe(true)
    expect(setFolderFolded(base, 'f1', false)).toBe(base)
  })
})

describe('bot-folders moves and drag drops', () => {
  it('moves keys into, between, and out of folders', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A]), folder('f2', 'B', [BOT_B])],
      root: [folderSlot('f1'), BOT_C, folderSlot('f2'), ROOM_1],
    })
    const into = moveKeyToFolder(base, BOT_C, 'f1')
    expect(into.root).toEqual([folderSlot('f1'), folderSlot('f2'), ROOM_1])
    expect(into.folders.map((entry) => entry.keys)).toEqual([[BOT_A, BOT_C], [BOT_B]])

    // already inside is a no-op
    expect(moveKeyToFolder(into, BOT_C, 'f1')).toBe(into)

    // moving from one folder to another removes it from the old folder
    const between = moveKeyToFolder(into, BOT_A, 'f2')
    expect(between.folders.map((entry) => entry.keys)).toEqual([[BOT_C], [BOT_B, BOT_A]])

    // null moves out to the end of root
    const out = moveKeyToFolder(between, BOT_A, null)
    expect(out.root).toEqual([folderSlot('f1'), folderSlot('f2'), ROOM_1, BOT_A])
    expect(out.folders.map((entry) => entry.keys)).toEqual([[BOT_C], [BOT_B]])
    // No folder on a loose key is a no-op
    expect(moveKeyToFolder(out, ROOM_1, null)).toBe(out)
  })

  it('inserts before/after within a folder and across containers', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A, BOT_B, BOT_C])],
      root: [folderSlot('f1'), ROOM_1],
    })
    // reorder within folder: BOT_C before BOT_A
    const reordered = dropKeyAdjacent(base, BOT_C, BOT_A, false)
    expect(reordered.folders[0]?.keys).toEqual([BOT_C, BOT_A, BOT_B])
    // BOT_C after BOT_B
    expect(dropKeyAdjacent(base, BOT_C, BOT_B, true).folders[0]?.keys).toEqual([BOT_A, BOT_B, BOT_C])
    // move root room into the folder before BOT_B
    const intoFolder = dropKeyAdjacent(base, ROOM_1, BOT_B, false)
    expect(intoFolder.folders[0]?.keys).toEqual([BOT_A, ROOM_1, BOT_B, BOT_C])
    expect(intoFolder.root).toEqual([folderSlot('f1')])
    // move folder member out to root after the folder slot
    const out = dropKeyAdjacent(base, BOT_B, folderSlot('f1'), true)
    expect(out.root).toEqual([folderSlot('f1'), BOT_B, ROOM_1])
    expect(out.folders[0]?.keys).toEqual([BOT_A, BOT_C])
    // dropping a key onto itself or the same position is a no-op
    expect(dropKeyAdjacent(base, BOT_A, BOT_A, true)).toBe(base)
    expect(dropKeyAdjacent(base, BOT_A, BOT_B, false)).toBe(base)
  })

  it('interleaves folders, bots, and rooms in one root order', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A])],
      root: [BOT_B, ROOM_1, folderSlot('f1'), BOT_C, ROOM_2],
    })
    // drag room before a bot
    const moved = dropKeyAdjacent(base, ROOM_2, BOT_B, false)
    expect(moved.root).toEqual([ROOM_2, BOT_B, ROOM_1, folderSlot('f1'), BOT_C])
    // drag folder between a bot and a room
    const folderMoved = moveFolderAdjacent(base, 'f1', BOT_C, true)
    expect(folderMoved.root).toEqual([BOT_B, ROOM_1, BOT_C, folderSlot('f1'), ROOM_2])
    // dragging a bot out of a folder to the root position before a room
    const out = dropKeyAdjacent(base, BOT_A, ROOM_1, false)
    expect(out.root).toEqual([BOT_B, BOT_A, ROOM_1, folderSlot('f1'), BOT_C, ROOM_2])
    expect(out.folders[0]?.keys).toEqual([])
  })

  it('snapshots the visible default order on the first drag', () => {
    const visible = [BOT_A, BOT_B, ROOM_1, ROOM_2]
    const effective = reconcileLayout(emptyLayout(), visible)
    expect(effective.root).toEqual(visible)
    const after = applyFolderDrop(
      effective,
      { kind: 'key', key: BOT_B },
      { kind: 'folder-into', folderId: 'f1' },
    )
    // First drag alone does not create a folder; use a layout where a folder
    // slot already exists at the end (the folder was just created from the
    // visible order) to check other rows do not jump.
    expect(after).toBeNull()
    const withFolder = createFolder(effective, { id: 'f1', name: 'Team', keys: [] })
    expect(withFolder.root).toEqual([...visible, folderSlot('f1')])
    const dropped = applyFolderDrop(
      withFolder,
      { kind: 'key', key: BOT_B },
      { kind: 'folder-into', folderId: 'f1' },
    )
    expect(dropped?.root).toEqual([BOT_A, ROOM_1, ROOM_2, folderSlot('f1')])
    expect(dropped?.folders[0]?.keys).toEqual([BOT_B])
  })

  it('applies folder drop targets and rejects nesting', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A]), folder('f2', 'B', [], true)],
      root: [folderSlot('f1'), BOT_B, folderSlot('f2'), ROOM_1],
    })
    // key onto folder top/bottom bands places it before/after the folder slot in root
    const before = applyFolderDrop(base, { kind: 'key', key: ROOM_1 }, { kind: 'folder-band', folderId: 'f1', position: 'before' })
    expect(before?.root).toEqual([ROOM_1, folderSlot('f1'), BOT_B, folderSlot('f2')])
    // key into a folded folder (header middle) appends to keys
    const intoFolded = applyFolderDrop(base, { kind: 'key', key: BOT_B }, { kind: 'folder-into', folderId: 'f2' })
    expect(intoFolded?.folders[1]).toMatchObject({ id: 'f2', folded: true, keys: [BOT_B] })
    expect(intoFolded?.root).toEqual([folderSlot('f1'), folderSlot('f2'), ROOM_1])
    // already inside is a no-op
    expect(applyFolderDrop(base, { kind: 'key', key: BOT_A }, { kind: 'folder-into', folderId: 'f1' })).toBeNull()
    // folder onto another folder's middle is inert (no nesting)
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'folder-into', folderId: 'f2' })).toBeNull()
    // folder bands reorder at root only
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'folder-band', folderId: 'f2', position: 'after' })?.root)
      .toEqual([BOT_B, folderSlot('f2'), folderSlot('f1'), ROOM_1])
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'folder-band', folderId: 'f1', position: 'after' })).toBeNull()
    // folder onto a root bot row band reorders in root
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f2' }, { kind: 'row-band', key: BOT_B, position: 'before' })?.root)
      .toEqual([folderSlot('f1'), folderSlot('f2'), BOT_B, ROOM_1])
    // folder onto a folder member row is rejected
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f2' }, { kind: 'row-band', key: BOT_A, position: 'after' })).toBeNull()
    // root end moves keys out of folders and folders to the end
    expect(applyFolderDrop(base, { kind: 'key', key: BOT_A }, { kind: 'root-end' })?.root)
      .toEqual([folderSlot('f1'), BOT_B, folderSlot('f2'), ROOM_1, BOT_A])
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f1' }, { kind: 'root-end' })?.root)
      .toEqual([BOT_B, folderSlot('f2'), ROOM_1, folderSlot('f1')])
    expect(applyFolderDrop(base, { kind: 'key', key: ROOM_1 }, { kind: 'root-end' })).toBeNull()
    expect(applyFolderDrop(base, { kind: 'folder', folderId: 'f2' }, { kind: 'root-end' })?.root)
      .toEqual([folderSlot('f1'), BOT_B, ROOM_1, folderSlot('f2')])
    const atEnd = layout({ folders: [folder('f1', 'A')], root: [BOT_B, folderSlot('f1')] })
    expect(applyFolderDrop(atEnd, { kind: 'folder', folderId: 'f1' }, { kind: 'root-end' })).toBeNull()
    // self drop is a no-op
    expect(applyFolderDrop(base, { kind: 'key', key: BOT_B }, { kind: 'row-band', key: BOT_B, position: 'after' })).toBeNull()
  })

  it('moves root entries and folder members up/down one visible step', () => {
    const unknownRoot = 'hst_x:bot_unknown_root'
    const unknownMember = 'hst_x:bot_unknown_member'
    const BOT_D = 'hst_local:bot_d'
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A, unknownMember, BOT_B, BOT_C])],
      root: [ROOM_1, folderSlot('f1'), unknownRoot, ROOM_2, BOT_D],
    })
    const isVisible = (key: string) => key !== unknownRoot && key !== unknownMember
    // Bot D moves up in root across the unknown entry to ROOM_2
    const movedRoot = moveKeyUpDown(base, BOT_D, -1, isVisible)
    expect(movedRoot.root).toEqual([ROOM_1, folderSlot('f1'), unknownRoot, BOT_D, ROOM_2])
    // ROOM_1 moves down past the folder slot
    expect(moveKeyUpDown(base, ROOM_1, 1, isVisible).root)
      .toEqual([folderSlot('f1'), ROOM_1, unknownRoot, ROOM_2, BOT_D])
    // folder moves up past ROOM_1 and down past ROOM_2
    expect(moveFolderUpDown(base, 'f1', -1, isVisible).root)
      .toEqual([folderSlot('f1'), ROOM_1, unknownRoot, ROOM_2, BOT_D])
    expect(moveFolderUpDown(base, 'f1', 1, isVisible).root)
      .toEqual([ROOM_1, ROOM_2, unknownRoot, folderSlot('f1'), BOT_D])
    // ends are no-ops
    expect(moveKeyUpDown(base, ROOM_1, -1, isVisible)).toBe(base)
    expect(moveKeyUpDown(base, BOT_D, 1, isVisible)).toBe(base)
    // member moves within the folder, skipping the unknown key
    const movedMember = moveKeyUpDown(base, BOT_C, -1, isVisible)
    expect(movedMember.folders[0]?.keys).toEqual([BOT_A, unknownMember, BOT_C, BOT_B])
    expect(moveKeyUpDown(base, BOT_C, 1, isVisible)).toBe(base)
    expect(moveKeyUpDown(base, BOT_A, -1, isVisible)).toBe(base)
  })
})

describe('bot-folders membership and deletion', () => {
  it('sets folder members, returning removed members to the root end', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A, 'hst_x:bot_unknown', BOT_B])],
      root: [folderSlot('f1'), BOT_C, ROOM_1],
    })
    const next = setFolderMembers(base, 'f1', ['hst_x:bot_unknown', BOT_B, ROOM_1])
    expect(next.folders[0]?.keys).toEqual(['hst_x:bot_unknown', BOT_B, ROOM_1])
    expect(next.root).toEqual([folderSlot('f1'), BOT_C, BOT_A])
  })

  it('removes a single member to the root end', () => {
    const base = layout({ folders: [folder('f1', 'A', [BOT_A, BOT_B])], root: [folderSlot('f1')] })
    expect(removeMember(base, 'f1', BOT_A)).toMatchObject({
      folders: [{ id: 'f1', keys: [BOT_B] }],
      root: [folderSlot('f1'), BOT_A],
    })
    expect(removeMember(base, 'f1', BOT_C)).toBe(base)
  })

  it('deletes a folder, returning members to the folder position in original order', () => {
    const base = layout({
      folders: [
        folder('f1', 'A', [BOT_B, ROOM_1, 'hst_x:bot_unknown']),
        folder('f2', 'B', [BOT_C]),
      ],
      root: [BOT_A, folderSlot('f1'), ROOM_2, folderSlot('f2')],
    })
    const next = deleteFolder(base, 'f1')
    expect(next.folders.map((entry) => entry.id)).toEqual(['f2'])
    expect(next.root).toEqual([BOT_A, BOT_B, ROOM_1, 'hst_x:bot_unknown', ROOM_2, folderSlot('f2')])
    expect(deleteFolder(base, 'missing')).toBe(base)
    const empty = layout({ folders: [folder('f1', 'Empty')], root: [folderSlot('f1'), BOT_A] })
    expect(deleteFolder(empty, 'f1')).toEqual(layout({ folders: [], root: [BOT_A] }))
  })
})

describe('bot-folders aggregate and drop helpers', () => {
  it('aggregates needs over working with counts', () => {
    expect(folderAggregate([])).toBeNull()
    expect(folderAggregate(['idle', 'stopped', 'offline'])).toBeNull()
    expect(folderAggregate(['working', 'idle', 'working'])).toEqual({ dotTone: 'info', count: 2 })
    expect(folderAggregate(['working', 'needs', 'idle', 'needs'])).toEqual({ dotTone: 'warning', count: 2 })
    expect(folderAggregate(['needs'])).toEqual({ dotTone: 'warning', count: 1 })
  })

  it('classifies folder and row drop bands', () => {
    expect(classifyFolderDropBand(10, 40, false)).toBe('before')
    expect(classifyFolderDropBand(20, 40, false)).toBe('into')
    expect(classifyFolderDropBand(10, 40, true)).toBe('before')
    expect(classifyFolderDropBand(20, 40, true)).toBe('none')
    expect(classifyFolderDropBand(35, 40, false)).toBe('after')
    expect(classifyFolderDropBand(0, 0, false)).toBe('none')
    expect(classifyRowDropBand(19, 40)).toBe('before')
    expect(classifyRowDropBand(20, 40)).toBe('after')
    expect(classifyRowDropBand(35, 40)).toBe('after')
  })

  it('computes auto-scroll deltas near the scroll edges', () => {
    expect(autoScrollDelta(200, 0, 400)).toBe(0)
    expect(autoScrollDelta(20, 0, 400)).toBeLessThan(0)
    expect(autoScrollDelta(-100, 0, 400)).toBe(-16)
    expect(autoScrollDelta(380, 0, 400)).toBeGreaterThan(0)
    expect(autoScrollDelta(900, 0, 400)).toBe(16)
    expect(autoScrollDelta(10, 0, 0)).toBe(0)
  })

  it('moves a key to the root end only when it is not already there', () => {
    const base = layout({
      folders: [folder('f1', 'A', [BOT_A])],
      root: [folderSlot('f1'), BOT_B],
    })
    expect(moveKeyToRootEnd(base, BOT_B)).toBe(base)
    expect(moveKeyToRootEnd(base, BOT_A).root).toEqual([folderSlot('f1'), BOT_B, BOT_A])
    expect(moveFolderToRootEnd(base, 'f1').root).toEqual([BOT_B, folderSlot('f1')])
    expect(moveFolderToRootEnd(moveFolderToRootEnd(base, 'f1'), 'f1').root).toEqual([BOT_B, folderSlot('f1')])
  })
})
