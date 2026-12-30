/**
 * Bots sidebar single-level folders.
 *
 * Folders hold bots (`${hostId}:${botId}`) and group rooms
 * (`group:${hostId}:${groupId}`). `root` is one unified manual order of peer
 * rows: folder slots (`folder:${folderId}`) and loose bot/room keys, freely
 * interleaved. Everything here is pure so the sidebar, drag handling, and
 * tests share one model.
 */

export const BOT_FOLDERS_STORAGE_KEY = 'icode.web.botFolders.v1'
export const BOT_FOLDERS_INVALID_KEY = 'icode.web.botFolders.v1.invalid'
export const FOLDER_SLOT_PREFIX = 'folder:'
export const FOLDER_VERSION = 1

export interface BotFolder {
  id: string
  name: string
  icon?: string
  folded: boolean
  keys: string[]
}

export interface BotFolderLayout {
  version: 1
  folders: BotFolder[]
  root: string[]
}

export interface FolderAggregate {
  dotTone: 'warning' | 'info'
  count: number
}

export type BotFolderDragSource =
  | { kind: 'folder'; folderId: string }
  | { kind: 'key'; key: string }

export type BotFolderDropTarget =
  | { kind: 'folder-band'; folderId: string; position: 'before' | 'after' }
  | { kind: 'folder-into'; folderId: string }
  | { kind: 'row-band'; key: string; position: 'before' | 'after' }
  | { kind: 'root-end' }

export type FolderDropBand = 'before' | 'after' | 'into' | 'none'
export type RowDropBand = 'before' | 'after'

export interface LayoutStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function emptyLayout(): BotFolderLayout {
  return { version: 1, folders: [], root: [] }
}

export function folderSlot(folderId: string): string {
  return `${FOLDER_SLOT_PREFIX}${folderId}`
}

export function isFolderSlot(key: string): boolean {
  return key.startsWith(FOLDER_SLOT_PREFIX)
}

export function folderIdFromSlot(slot: string): string {
  return slot.slice(FOLDER_SLOT_PREFIX.length)
}

export function groupRoomKey(group: { hostId: string; id: string }): string {
  return `group:${group.hostId}:${group.id}`
}

export function normalizeFolderName(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

export function folderNameError(
  layout: BotFolderLayout,
  name: string,
  exceptFolderId?: string,
): 'empty' | 'duplicate' | null {
  if (name.trim() === '') return 'empty'
  const normalized = normalizeFolderName(name)
  for (const folder of layout.folders) {
    if (exceptFolderId !== undefined && folder.id === exceptFolderId) continue
    if (normalizeFolderName(folder.name) === normalized) return 'duplicate'
  }
  return null
}

// ---------------------------------------------------------------- validation

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function parseFolder(value: unknown): BotFolder | null {
  if (!isRecord(value)) return null
  if (!isNonEmptyString(value.id)) return null
  if (typeof value.name !== 'string' || value.name.trim() === '') return null
  if (value.icon !== undefined && typeof value.icon !== 'string') return null
  if (typeof value.folded !== 'boolean') return null
  if (!Array.isArray(value.keys)) return null
  const keys: string[] = []
  const seen = new Set<string>()
  for (const key of value.keys) {
    if (!isNonEmptyString(key) || isFolderSlot(key) || seen.has(key)) return null
    seen.add(key)
    keys.push(key)
  }
  const folder: BotFolder = {
    id: value.id,
    name: value.name,
    folded: value.folded,
    keys,
  }
  if (typeof value.icon === 'string' && value.icon !== '') folder.icon = value.icon
  return folder
}

export function validateLayout(value: unknown): BotFolderLayout | null {
  if (!isRecord(value)) return null
  if (value.version !== FOLDER_VERSION) return null
  if (!Array.isArray(value.folders) || !Array.isArray(value.root)) return null

  const folders: BotFolder[] = []
  const folderIds = new Set<string>()
  const folderNames = new Set<string>()
  const assignedKeys = new Set<string>()
  for (const rawFolder of value.folders) {
    const folder = parseFolder(rawFolder)
    if (folder === null) return null
    if (folderIds.has(folder.id)) return null
    const normalized = normalizeFolderName(folder.name)
    if (folderNames.has(normalized)) return null
    for (const key of folder.keys) {
      if (assignedKeys.has(key)) return null
      assignedKeys.add(key)
    }
    folderIds.add(folder.id)
    folderNames.add(normalized)
    folders.push(folder)
  }

  const root: string[] = []
  const rootSeen = new Set<string>()
  const rootSlots = new Set<string>()
  for (const entry of value.root) {
    if (!isNonEmptyString(entry) || rootSeen.has(entry)) return null
    rootSeen.add(entry)
    if (isFolderSlot(entry)) {
      const folderId = folderIdFromSlot(entry)
      if (!folderIds.has(folderId)) return null
      rootSlots.add(folderId)
    } else if (assignedKeys.has(entry)) {
      return null
    }
    root.push(entry)
  }
  for (const folderId of folderIds) {
    if (!rootSlots.has(folderId)) return null
  }
  return { version: 1, folders, root }
}

export function serializeLayout(layout: BotFolderLayout): string {
  return JSON.stringify(layout)
}

export function parseStoredLayout(raw: string | null): { layout: BotFolderLayout; invalid: boolean } {
  if (raw === null) return { layout: emptyLayout(), invalid: false }
  try {
    const parsed: unknown = JSON.parse(raw)
    const layout = validateLayout(parsed)
    if (layout === null) return { layout: emptyLayout(), invalid: true }
    return { layout, invalid: false }
  } catch {
    return { layout: emptyLayout(), invalid: true }
  }
}

/** Reads the stored layout; invalid raw JSON is backed up and replaced with an empty layout. */
export function readStoredLayout(storage: LayoutStorage): BotFolderLayout {
  let raw: string | null
  try {
    raw = storage.getItem(BOT_FOLDERS_STORAGE_KEY)
  } catch {
    return emptyLayout()
  }
  if (raw === null) return emptyLayout()
  const parsed = parseStoredLayout(raw)
  if (!parsed.invalid) return parsed.layout
  try {
    storage.setItem(BOT_FOLDERS_INVALID_KEY, raw)
    storage.setItem(BOT_FOLDERS_STORAGE_KEY, serializeLayout(emptyLayout()))
  } catch {
    // Storage is unavailable; the sidebar still uses the empty layout.
  }
  return emptyLayout()
}

export function writeStoredLayout(storage: LayoutStorage, layout: BotFolderLayout): void {
  try {
    storage.setItem(BOT_FOLDERS_STORAGE_KEY, serializeLayout(layout))
  } catch {
    // Storage is unavailable; the in-memory layout still applies.
  }
}

export function backupInvalidLayout(storage: LayoutStorage, raw: string): void {
  try {
    storage.setItem(BOT_FOLDERS_INVALID_KEY, raw)
  } catch {
    // Storage is unavailable; nothing more to preserve.
  }
}

// ------------------------------------------------------------ layout helpers

function sameLayoutOrder(a: BotFolderLayout, b: BotFolderLayout): boolean {
  if (a === b) return true
  if (a.root.length !== b.root.length || a.folders.length !== b.folders.length) return false
  for (let index = 0; index < a.root.length; index += 1) {
    if (a.root[index] !== b.root[index]) return false
  }
  for (let index = 0; index < a.folders.length; index += 1) {
    const left = a.folders[index]
    const right = b.folders[index]
    if (left === undefined || right === undefined) return false
    if (left.id !== right.id || left.keys.length !== right.keys.length) return false
    for (let keyIndex = 0; keyIndex < left.keys.length; keyIndex += 1) {
      if (left.keys[keyIndex] !== right.keys[keyIndex]) return false
    }
  }
  return true
}

type LocatedKey =
  | { kind: 'folder'; folderId: string; index: number }
  | { kind: 'root'; index: number }

function locateKey(layout: BotFolderLayout, key: string): LocatedKey | null {
  for (const folder of layout.folders) {
    const index = folder.keys.indexOf(key)
    if (index !== -1) return { kind: 'folder', folderId: folder.id, index }
  }
  if (isFolderSlot(key)) return null
  const index = layout.root.indexOf(key)
  return index === -1 ? null : { kind: 'root', index }
}

function locateTarget(layout: BotFolderLayout, targetKey: string): LocatedKey | null {
  if (isFolderSlot(targetKey)) {
    const index = layout.root.indexOf(targetKey)
    return index === -1 ? null : { kind: 'root', index }
  }
  for (const folder of layout.folders) {
    const index = folder.keys.indexOf(targetKey)
    if (index !== -1) return { kind: 'folder', folderId: folder.id, index }
  }
  const index = layout.root.indexOf(targetKey)
  return index === -1 ? null : { kind: 'root', index }
}

export function folderContainingKey(layout: BotFolderLayout, key: string): BotFolder | undefined {
  return layout.folders.find((folder) => folder.keys.includes(key))
}

export function folderContainingGroupId(layout: BotFolderLayout, groupId: string): BotFolder | undefined {
  return layout.folders.find((folder) => folder.keys.some((key) => {
    if (!key.startsWith('group:')) return false
    const parts = key.split(':')
    return parts.length === 3 && parts[2] === groupId
  }))
}

export function reconcileLayout(
  layout: BotFolderLayout,
  knownKeys: readonly string[],
): BotFolderLayout {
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
  if (missing.length === 0) return layout
  return { ...layout, root: [...layout.root, ...missing] }
}

function sanitizeMemberKeys(
  layout: BotFolderLayout,
  keys: readonly string[],
  folderId: string,
): string[] {
  const blocked = new Set<string>()
  for (const folder of layout.folders) {
    if (folder.id === folderId) continue
    for (const key of folder.keys) blocked.add(key)
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const key of keys) {
    if (key === '' || isFolderSlot(key) || blocked.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

export function createFolder(
  layout: BotFolderLayout,
  input: { id: string; name: string; icon?: string; folded?: boolean; keys?: readonly string[] },
): BotFolderLayout {
  if (!isNonEmptyString(input.id)) return layout
  if (layout.folders.some((folder) => folder.id === input.id)) return layout
  if (folderNameError(layout, input.name) !== null) return layout
  const keys = sanitizeMemberKeys(layout, input.keys ?? [], input.id)
  const taken = new Set(keys)
  const folder: BotFolder = {
    id: input.id,
    name: input.name.trim(),
    folded: input.folded ?? false,
    keys,
  }
  if (input.icon !== undefined && input.icon !== '') folder.icon = input.icon
  const root = layout.root.filter((entry) => !taken.has(entry))
  return {
    version: 1,
    folders: [...layout.folders, folder],
    root: [...root, folderSlot(folder.id)],
  }
}

export function renameFolder(layout: BotFolderLayout, folderId: string, name: string): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined) return layout
  if (folderNameError(layout, name, folderId) !== null) return layout
  const trimmed = name.trim()
  if (trimmed === folder.name) return layout
  return {
    ...layout,
    folders: layout.folders.map((entry) => (
      entry.id === folderId ? { ...entry, name: trimmed } : entry
    )),
  }
}

export function setFolderIcon(layout: BotFolderLayout, folderId: string, icon: string | undefined): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined) return layout
  const normalized = icon === undefined || icon === '' ? undefined : icon
  if (folder.icon === normalized) return layout
  return {
    ...layout,
    folders: layout.folders.map((entry) => {
      if (entry.id !== folderId) return entry
      const { icon: _previous, ...rest } = entry
      return normalized === undefined ? rest : { ...rest, icon: normalized }
    }),
  }
}

export function setFolderFolded(layout: BotFolderLayout, folderId: string, folded: boolean): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined || folder.folded === folded) return layout
  return {
    ...layout,
    folders: layout.folders.map((entry) => (
      entry.id === folderId ? { ...entry, folded } : entry
    )),
  }
}

export function moveKeyToFolder(
  layout: BotFolderLayout,
  key: string,
  folderId: string | null,
): BotFolderLayout {
  if (key === '' || isFolderSlot(key)) return layout
  if (folderId === null) {
    const source = locateKey(layout, key)
    if (source === null || source.kind === 'root') return layout
    const folders = layout.folders.map((folder) => (
      folder.id === source.folderId
        ? { ...folder, keys: folder.keys.filter((entry) => entry !== key) }
        : folder
    ))
    return { version: 1, folders, root: [...layout.root, key] }
  }
  const target = layout.folders.find((folder) => folder.id === folderId)
  if (target === undefined) return layout
  if (target.keys.includes(key)) return layout
  const source = locateKey(layout, key)
  let root = layout.root
  const folders = layout.folders.map((folder) => {
    if (folder.id === folderId) return { ...folder, keys: [...folder.keys, key] }
    if (source !== null && source.kind === 'folder' && source.folderId === folder.id) {
      return { ...folder, keys: folder.keys.filter((entry) => entry !== key) }
    }
    return folder
  })
  if (source !== null && source.kind === 'root') {
    root = root.filter((entry) => entry !== key)
  }
  return { version: 1, folders, root }
}

export function removeMember(layout: BotFolderLayout, folderId: string, key: string): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined || !folder.keys.includes(key)) return layout
  return {
    version: 1,
    folders: layout.folders.map((entry) => (
      entry.id === folderId
        ? { ...entry, keys: entry.keys.filter((member) => member !== key) }
        : entry
    )),
    root: [...layout.root, key],
  }
}

export function setFolderMembers(
  layout: BotFolderLayout,
  folderId: string,
  nextKeys: readonly string[],
): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined) return layout
  const keys = sanitizeMemberKeys(layout, nextKeys, folderId)
  const nextSet = new Set(keys)
  const currentSet = new Set(folder.keys)
  const removed = folder.keys.filter((key) => !nextSet.has(key))
  const added = new Set(keys.filter((key) => !currentSet.has(key)))
  const folders = layout.folders.map((entry) => (
    entry.id === folderId ? { ...entry, keys } : entry
  ))
  if (removed.length === 0 && added.size === 0) {
    const same = folder.keys.length === keys.length && folder.keys.every((key, index) => key === keys[index])
    if (same) return layout
  }
  const root = layout.root.filter((entry) => !added.has(entry))
  for (const key of removed) root.push(key)
  return { version: 1, folders, root }
}

export function deleteFolder(layout: BotFolderLayout, folderId: string): BotFolderLayout {
  const folder = layout.folders.find((entry) => entry.id === folderId)
  if (folder === undefined) return layout
  const slot = folderSlot(folderId)
  const slotIndex = layout.root.indexOf(slot)
  const root = [...layout.root]
  if (slotIndex !== -1) {
    root.splice(slotIndex, 1, ...folder.keys)
  } else {
    root.push(...folder.keys)
  }
  return {
    version: 1,
    folders: layout.folders.filter((entry) => entry.id !== folderId),
    root,
  }
}

export function dropKeyAdjacent(
  layout: BotFolderLayout,
  key: string,
  targetKey: string,
  after: boolean,
): BotFolderLayout {
  if (key === '' || isFolderSlot(key) || key === targetKey) return layout
  const target = locateTarget(layout, targetKey)
  if (target === null) return layout
  const folders = layout.folders.map((folder) => ({ ...folder, keys: [...folder.keys] }))
  const root = [...layout.root]
  const source = locateKey(layout, key)
  if (source !== null) {
    if (source.kind === 'folder') {
      const folder = folders.find((entry) => entry.id === source.folderId)
      folder?.keys.splice(source.index, 1)
    } else {
      root.splice(source.index, 1)
    }
  }
  if (target.kind === 'root') {
    const targetIndex = root.indexOf(targetKey)
    if (targetIndex === -1) return layout
    root.splice(targetIndex + (after ? 1 : 0), 0, key)
  } else {
    const folder = folders.find((entry) => entry.id === target.folderId)
    if (folder === undefined) return layout
    const targetIndex = folder.keys.indexOf(targetKey)
    if (targetIndex === -1) return layout
    folder.keys.splice(targetIndex + (after ? 1 : 0), 0, key)
  }
  const next: BotFolderLayout = { version: 1, folders, root }
  return sameLayoutOrder(layout, next) ? layout : next
}

export function moveFolderAdjacent(
  layout: BotFolderLayout,
  folderId: string,
  targetEntry: string,
  after: boolean,
): BotFolderLayout {
  if (!layout.folders.some((folder) => folder.id === folderId)) return layout
  const slot = folderSlot(folderId)
  if (targetEntry === slot) return layout
  if (!layout.root.includes(slot) || !layout.root.includes(targetEntry)) return layout
  const root = layout.root.filter((entry) => entry !== slot)
  const targetIndex = root.indexOf(targetEntry)
  if (targetIndex === -1) return layout
  root.splice(targetIndex + (after ? 1 : 0), 0, slot)
  const next: BotFolderLayout = { ...layout, root }
  return sameLayoutOrder(layout, next) ? layout : next
}

export function moveFolderToRootEnd(layout: BotFolderLayout, folderId: string): BotFolderLayout {
  const slot = folderSlot(folderId)
  if (!layout.folders.some((folder) => folder.id === folderId)) return layout
  if (!layout.root.includes(slot)) return layout
  if (layout.root[layout.root.length - 1] === slot) return layout
  const root = layout.root.filter((entry) => entry !== slot)
  root.push(slot)
  const next: BotFolderLayout = { ...layout, root }
  return sameLayoutOrder(layout, next) ? layout : next
}

export function moveKeyToRootEnd(layout: BotFolderLayout, key: string): BotFolderLayout {
  if (key === '' || isFolderSlot(key)) return layout
  const source = locateKey(layout, key)
  if (source === null) return layout
  if (source.kind === 'root' && source.index === layout.root.length - 1) return layout
  if (source.kind === 'folder') {
    const folders = layout.folders.map((folder) => (
      folder.id === source.folderId
        ? { ...folder, keys: folder.keys.filter((entry) => entry !== key) }
        : folder
    ))
    return { version: 1, folders, root: [...layout.root, key] }
  }
  const root = layout.root.filter((entry) => entry !== key)
  root.push(key)
  const next: BotFolderLayout = { ...layout, root }
  return sameLayoutOrder(layout, next) ? layout : next
}

function moveInArrayUpDown(
  entries: string[],
  target: string,
  direction: -1 | 1,
  isVisible: (entry: string) => boolean,
): string[] | null {
  const visibleIndices: number[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry !== undefined && isVisible(entry)) visibleIndices.push(index)
  }
  const position = visibleIndices.findIndex((index) => entries[index] === target)
  if (position === -1) return null
  const neighborPosition = position + direction
  const currentIndex = visibleIndices[position]
  const neighborIndex = visibleIndices[neighborPosition]
  if (currentIndex === undefined || neighborIndex === undefined) return null
  const next = [...entries]
  const currentEntry = next[currentIndex]
  const neighborEntry = next[neighborIndex]
  if (currentEntry === undefined || neighborEntry === undefined) return null
  next[currentIndex] = neighborEntry
  next[neighborIndex] = currentEntry
  return next
}

export function moveKeyUpDown(
  layout: BotFolderLayout,
  key: string,
  direction: -1 | 1,
  isVisible: (key: string) => boolean = () => true,
): BotFolderLayout {
  const source = locateKey(layout, key)
  if (source === null) return layout
  if (source.kind === 'folder') {
    const folder = layout.folders.find((entry) => entry.id === source.folderId)
    if (folder === undefined) return layout
    const keys = moveInArrayUpDown(folder.keys, key, direction, isVisible)
    if (keys === null) return layout
    return {
      ...layout,
      folders: layout.folders.map((entry) => (
        entry.id === folder.id ? { ...entry, keys } : entry
      )),
    }
  }
  const root = moveInArrayUpDown(
    layout.root,
    key,
    direction,
    (entry) => isFolderSlot(entry) || isVisible(entry),
  )
  if (root === null) return layout
  return { ...layout, root }
}

export function moveFolderUpDown(
  layout: BotFolderLayout,
  folderId: string,
  direction: -1 | 1,
  isVisible: (key: string) => boolean = () => true,
): BotFolderLayout {
  const slot = folderSlot(folderId)
  if (!layout.folders.some((folder) => folder.id === folderId)) return layout
  if (!layout.root.includes(slot)) return layout
  const root = moveInArrayUpDown(
    layout.root,
    slot,
    direction,
    (entry) => isFolderSlot(entry) || isVisible(entry),
  )
  if (root === null) return layout
  return { ...layout, root }
}

export function applyFolderDrop(
  layout: BotFolderLayout,
  source: BotFolderDragSource,
  target: BotFolderDropTarget,
): BotFolderLayout | null {
  if (source.kind === 'folder') {
    if (!layout.folders.some((folder) => folder.id === source.folderId)) return null
    switch (target.kind) {
      case 'folder-band': {
        if (target.folderId === source.folderId) return null
        if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
        const next = moveFolderAdjacent(
          layout, source.folderId, folderSlot(target.folderId), target.position === 'after',
        )
        return next === layout ? null : next
      }
      case 'folder-into':
        return null
      case 'row-band': {
        if (locateTarget(layout, target.key)?.kind === 'folder') return null
        const next = moveFolderAdjacent(layout, source.folderId, target.key, target.position === 'after')
        return next === layout ? null : next
      }
      case 'root-end': {
        const next = moveFolderToRootEnd(layout, source.folderId)
        return next === layout ? null : next
      }
    }
  }

  if (source.key === '' || isFolderSlot(source.key)) return null
  switch (target.kind) {
    case 'folder-band': {
      if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
      const next = dropKeyAdjacent(
        layout, source.key, folderSlot(target.folderId), target.position === 'after',
      )
      return next === layout ? null : next
    }
    case 'folder-into': {
      if (!layout.folders.some((folder) => folder.id === target.folderId)) return null
      if (folderContainingKey(layout, source.key)?.id === target.folderId) return null
      const next = moveKeyToFolder(layout, source.key, target.folderId)
      return next === layout ? null : next
    }
    case 'row-band': {
      if (target.key === source.key) return null
      if (locateTarget(layout, target.key) === null) return null
      const next = dropKeyAdjacent(layout, source.key, target.key, target.position === 'after')
      return next === layout ? null : next
    }
    case 'root-end': {
      const next = moveKeyToRootEnd(layout, source.key)
      return next === layout ? null : next
    }
  }
}

export function folderAggregate(activities: readonly string[]): FolderAggregate | null {
  let needs = 0
  let working = 0
  for (const activity of activities) {
    if (activity === 'needs') needs += 1
    else if (activity === 'working') working += 1
  }
  if (needs > 0) return { dotTone: 'warning', count: needs }
  if (working > 0) return { dotTone: 'info', count: working }
  return null
}

export function classifyFolderDropBand(
  offsetY: number,
  height: number,
  draggingFolder: boolean,
): FolderDropBand {
  if (height <= 0) return 'none'
  const ratio = offsetY / height
  if (ratio <= 0.25) return 'before'
  if (ratio >= 0.75) return 'after'
  return draggingFolder ? 'none' : 'into'
}

export function classifyRowDropBand(offsetY: number, height: number): RowDropBand {
  return height > 0 && offsetY >= height / 2 ? 'after' : 'before'
}

export function autoScrollDelta(
  clientY: number,
  top: number,
  bottom: number,
  margin = 40,
  maxStep = 16,
): number {
  const height = bottom - top
  if (height <= 0) return 0
  const edge = Math.min(margin, height / 2)
  if (edge <= 0) return 0
  if (clientY < top + edge) {
    const strength = Math.min(1, (top + edge - clientY) / edge)
    return -Math.max(1, Math.round(strength * maxStep))
  }
  if (clientY > bottom - edge) {
    const strength = Math.min(1, (clientY - (bottom - edge)) / edge)
    return Math.max(1, Math.round(strength * maxStep))
  }
  return 0
}
