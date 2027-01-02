/**
 * Local workspace state for Bot group rooms and Bot Chats.
 *
 * Remembers which read-only workspace files were open, which one was active,
 * and the right-side panel selection per room/bot. Stored in localStorage
 * (`icode.web.botWorkspaceState.v1`); parsing, validation and reconciliation
 * are pure so the views and unit tests share one model. Storage access is
 * injectable and failures degrade silently to an in-memory mirror.
 */

export const BOT_WORKSPACE_STATE_STORAGE_KEY = 'icode.web.botWorkspaceState.v1'
export const BOT_WORKSPACE_STATE_VERSION = 1
export const MAX_WORKSPACE_FILE_TABS = 24
export const MAX_WORKSPACE_STATES = 50
export const MAX_WORKSPACE_PATH_LENGTH = 4096
export const MAX_WORKSPACE_NAME_LENGTH = 256
export const MAX_WORKSPACE_ID_LENGTH = 512

export type GroupSidePanel = 'items' | 'members' | 'files'
export type BotSidePanel = 'activity' | 'files'

export type GroupFileTab =
  | { kind: 'group'; key: string; path: string }
  | {
      kind: 'member'
      key: string
      path: string
      memberId: string
      memberName: string
      hostId: string
      botId: string
    }

export interface GroupWorkspaceFileTabs {
  open: GroupFileTab[]
  activeKey: string | null
}

export interface BotWorkspaceFileTabs {
  open: string[]
  active: string | null
}

export interface GroupWorkspaceState {
  fileTabs: GroupWorkspaceFileTabs
  sidePanel: GroupSidePanel | null
}

export interface BotWorkspaceState {
  fileTabs: BotWorkspaceFileTabs
  sidePanel: BotSidePanel | null
}

export interface PersistedGroupWorkspaceEntry {
  fileTabs: GroupWorkspaceFileTabs
  sidePanel: GroupSidePanel | null
  updatedAt: number
}

export interface PersistedBotWorkspaceEntry {
  fileTabs: BotWorkspaceFileTabs
  sidePanel: BotSidePanel | null
  updatedAt: number
}

export type PersistedWorkspaceEntry = PersistedGroupWorkspaceEntry | PersistedBotWorkspaceEntry

export interface PersistedBotWorkspaceState {
  version: 1
  spaces: Record<string, PersistedWorkspaceEntry>
}

export interface WorkspaceStateStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface WorkspaceStateOptions {
  storage?: WorkspaceStateStorage | null
  now?: number
}

/** Accepts either an options object or a storage-like object directly. */
export type WorkspaceStateStorageArg = WorkspaceStateOptions | WorkspaceStateStorage | null | undefined

export interface GroupMemberIdentity {
  id: string
  name: string
  botHostId: string
  botId: string
}

export interface ReconcileGroupFileTabsResult {
  open: GroupFileTab[]
  activeKey: string | null
  changed: boolean
}

interface ParsedDoc {
  version: 1
  spaces: Record<string, PersistedWorkspaceEntry>
}

interface DocReadResult {
  doc: ParsedDoc | null
  raw: string | null
  readable: boolean
}

const fallbackByStorage = new WeakMap<WorkspaceStateStorage, ParsedDoc>()
let fallbackWithoutStorage: ParsedDoc | null = null

export function groupWorkspaceStateKey(groupId: string): string {
  return `group:${groupId}`
}

export function botWorkspaceStateKey(hostId: string, botId: string): string {
  // Encode each id so colons/special characters cannot make two different
  // (host, bot) pairs collide and the key never needs to be split back apart.
  return `bot:${encodeURIComponent(hostId)}:${encodeURIComponent(botId)}`
}

export function emptyGroupWorkspaceState(): GroupWorkspaceState {
  return { fileTabs: { open: [], activeKey: null }, sidePanel: 'items' }
}

export function emptyBotWorkspaceState(): BotWorkspaceState {
  return { fileTabs: { open: [], active: null }, sidePanel: null }
}

// ---------------------------------------------------------------- validation

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value !== '' && value.length <= maxLength
}

function clampName(value: string): string {
  return value.length > MAX_WORKSPACE_NAME_LENGTH
    ? value.slice(0, MAX_WORKSPACE_NAME_LENGTH)
    : value
}

function sanitizeGroupFileTab(raw: unknown): GroupFileTab | null {
  if (!isRecord(raw)) return null
  if (!isBoundedString(raw.path, MAX_WORKSPACE_PATH_LENGTH)) return null
  if (raw.kind === 'group') {
    if (typeof raw.key !== 'string' || raw.key !== `group:${raw.path}`) return null
    return { kind: 'group', key: raw.key, path: raw.path }
  }
  if (raw.kind !== 'member') return null
  if (!isBoundedString(raw.memberId, MAX_WORKSPACE_ID_LENGTH)) return null
  if (!isBoundedString(raw.hostId, MAX_WORKSPACE_ID_LENGTH)) return null
  if (!isBoundedString(raw.botId, MAX_WORKSPACE_ID_LENGTH)) return null
  if (!isNonEmptyString(raw.memberName)) return null
  if (typeof raw.key !== 'string' || raw.key !== `member:${raw.memberId}:${raw.path}`) return null
  return {
    kind: 'member',
    key: raw.key,
    path: raw.path,
    memberId: raw.memberId,
    memberName: clampName(raw.memberName),
    hostId: raw.hostId,
    botId: raw.botId,
  }
}

export function sanitizeGroupFileTabs(
  open: unknown,
  activeKey: unknown,
): GroupWorkspaceFileTabs {
  const tabs: GroupFileTab[] = []
  if (Array.isArray(open)) {
    const seen = new Set<string>()
    for (const raw of open) {
      if (tabs.length >= MAX_WORKSPACE_FILE_TABS) break
      const tab = sanitizeGroupFileTab(raw)
      if (tab === null || seen.has(tab.key)) continue
      seen.add(tab.key)
      tabs.push(tab)
    }
  }
  const active = typeof activeKey === 'string' && tabs.some((tab) => tab.key === activeKey)
    ? activeKey
    : null
  return { open: tabs, activeKey: active }
}

export function sanitizeBotFileTabs(
  open: unknown,
  active: unknown,
): BotWorkspaceFileTabs {
  const tabs: string[] = []
  if (Array.isArray(open)) {
    const seen = new Set<string>()
    for (const raw of open) {
      if (tabs.length >= MAX_WORKSPACE_FILE_TABS) break
      if (!isBoundedString(raw, MAX_WORKSPACE_PATH_LENGTH)) continue
      if (seen.has(raw)) continue
      seen.add(raw)
      tabs.push(raw)
    }
  }
  const activePath = typeof active === 'string' && tabs.includes(active) ? active : null
  return { open: tabs, active: activePath }
}

function normalizeGroupSidePanel(value: unknown): GroupSidePanel | null {
  if (value === null) return null
  return value === 'items' || value === 'members' || value === 'files' ? value : 'items'
}

function normalizeBotSidePanel(value: unknown): BotSidePanel | null {
  return value === 'activity' || value === 'files' ? value : null
}

// -------------------------------------------------------------- storage read

function parseGroupEntry(raw: unknown): PersistedGroupWorkspaceEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null
  if (!isRecord(raw.fileTabs) || !Array.isArray(raw.fileTabs.open)) return null
  return {
    fileTabs: sanitizeGroupFileTabs(raw.fileTabs.open, raw.fileTabs.activeKey),
    sidePanel: normalizeGroupSidePanel(raw.sidePanel),
    updatedAt: raw.updatedAt,
  }
}

function parseBotEntry(raw: unknown): PersistedBotWorkspaceEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null
  if (!isRecord(raw.fileTabs) || !Array.isArray(raw.fileTabs.open)) return null
  return {
    fileTabs: sanitizeBotFileTabs(raw.fileTabs.open, raw.fileTabs.active),
    sidePanel: normalizeBotSidePanel(raw.sidePanel),
    updatedAt: raw.updatedAt,
  }
}

function parseDoc(raw: string | null): ParsedDoc | null {
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (parsed.version !== BOT_WORKSPACE_STATE_VERSION) return null
  if (!isRecord(parsed.spaces)) return null
  const entries: Array<[string, PersistedWorkspaceEntry]> = []
  for (const [key, value] of Object.entries(parsed.spaces)) {
    if (key.startsWith('group:')) {
      const entry = parseGroupEntry(value)
      if (entry !== null) entries.push([key, entry])
    } else if (key.startsWith('bot:')) {
      const entry = parseBotEntry(value)
      if (entry !== null) entries.push([key, entry])
    }
  }
  // Keep the newest spaces only (global LRU cap).
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt)
  const spaces: Record<string, PersistedWorkspaceEntry> = {}
  for (const [key, entry] of entries.slice(0, MAX_WORKSPACE_STATES)) {
    spaces[key] = entry
  }
  return { version: BOT_WORKSPACE_STATE_VERSION, spaces }
}

function getDefaultStorage(): WorkspaceStateStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage !== null && window.localStorage !== undefined) {
      return window.localStorage
    }
  } catch {
    // Storage can be disabled (for example in hardened privacy modes).
  }
  return null
}

function looksLikeStorage(value: unknown): value is WorkspaceStateStorage {
  return isRecord(value) && typeof (value as { getItem?: unknown }).getItem === 'function'
}

function resolveStorage(arg: WorkspaceStateStorageArg): WorkspaceStateStorage | null {
  if (arg === undefined) return getDefaultStorage()
  if (arg === null) return null
  if (looksLikeStorage(arg)) return arg
  if ('storage' in arg) return arg.storage ?? null
  return getDefaultStorage()
}

function resolveNow(arg: WorkspaceStateStorageArg): number {
  if (!looksLikeStorage(arg) && arg !== null && arg !== undefined && 'now' in arg) {
    const now = arg.now
    if (typeof now === 'number' && Number.isFinite(now)) return now
  }
  return Date.now()
}

function getFallback(storage: WorkspaceStateStorage | null): ParsedDoc | null {
  if (storage === null) return fallbackWithoutStorage
  return fallbackByStorage.get(storage) ?? null
}

function setFallback(storage: WorkspaceStateStorage | null, doc: ParsedDoc): void {
  if (storage === null) fallbackWithoutStorage = doc
  else fallbackByStorage.set(storage, doc)
}

function clearFallback(storage: WorkspaceStateStorage | null): void {
  if (storage === null) fallbackWithoutStorage = null
  else fallbackByStorage.delete(storage)
}

function readDocWithState(storage: WorkspaceStateStorage | null): DocReadResult {
  const fallback = getFallback(storage)
  if (storage === null) return { doc: fallback, raw: null, readable: false }
  let raw: string | null = null
  let readable = false
  try {
    raw = storage.getItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    readable = true
  } catch {
    readable = false
  }
  // A previously failed write left the newest state in memory; prefer it
  // until a write or removal succeeds against storage again.
  if (fallback !== null) return { doc: fallback, raw, readable }
  if (!readable) return { doc: null, raw: null, readable: false }
  if (raw === null) return { doc: null, raw: null, readable: true }
  return { doc: parseDoc(raw), raw, readable: true }
}

function persistDoc(storage: WorkspaceStateStorage | null, doc: ParsedDoc): void {
  const serialized = JSON.stringify({
    version: BOT_WORKSPACE_STATE_VERSION,
    spaces: doc.spaces,
  })
  if (storage !== null) {
    try {
      if (Object.keys(doc.spaces).length === 0) {
        if (typeof storage.removeItem === 'function') {
          storage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
        } else {
          storage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, serialized)
        }
      } else {
        storage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, serialized)
      }
      clearFallback(storage)
      return
    } catch {
      // Quota exceeded or storage disabled: keep an in-memory mirror instead.
    }
  }
  setFallback(storage, doc)
}

function pruneSpaces(
  spaces: Record<string, PersistedWorkspaceEntry>,
  protectedKey: string,
): void {
  const keys = Object.keys(spaces)
  if (keys.length <= MAX_WORKSPACE_STATES) return
  const removable = keys
    .filter((key) => key !== protectedKey)
    .sort((left, right) => {
      const leftEntry = spaces[left]
      const rightEntry = spaces[right]
      const diff = (leftEntry?.updatedAt ?? 0) - (rightEntry?.updatedAt ?? 0)
      if (diff !== 0) return diff
      return left < right ? -1 : left > right ? 1 : 0
    })
  let excess = keys.length - MAX_WORKSPACE_STATES
  for (const key of removable) {
    if (excess <= 0) break
    delete spaces[key]
    excess -= 1
  }
}

function writeSpace(
  spaceKey: string,
  buildEntry: (now: number) => PersistedWorkspaceEntry,
  options: WorkspaceStateStorageArg,
): void {
  const storage = resolveStorage(options)
  const now = resolveNow(options)
  const existing = readDocWithState(storage).doc
  const spaces: Record<string, PersistedWorkspaceEntry> = { ...(existing?.spaces ?? {}) }
  spaces[spaceKey] = buildEntry(now)
  pruneSpaces(spaces, spaceKey)
  persistDoc(storage, { version: BOT_WORKSPACE_STATE_VERSION, spaces })
}

function removeSpace(spaceKey: string, options: WorkspaceStateStorageArg): void {
  const storage = resolveStorage(options)
  const result = readDocWithState(storage)
  if (result.doc !== null) {
    if (!Object.prototype.hasOwnProperty.call(result.doc.spaces, spaceKey)) return
    const spaces = { ...result.doc.spaces }
    delete spaces[spaceKey]
    persistDoc(storage, { version: BOT_WORKSPACE_STATE_VERSION, spaces })
    return
  }
  // A corrupt stored record cannot be edited in place; clear it on removal.
  if (result.readable && result.raw !== null) {
    persistDoc(storage, { version: BOT_WORKSPACE_STATE_VERSION, spaces: {} })
  }
}

// ------------------------------------------------------------------- public

export function readGroupWorkspaceState(
  groupId: string,
  options?: WorkspaceStateStorageArg,
): GroupWorkspaceState {
  const storage = resolveStorage(options)
  const doc = readDocWithState(storage).doc
  const key = groupWorkspaceStateKey(groupId)
  const entry = doc !== null && Object.prototype.hasOwnProperty.call(doc.spaces, key)
    ? doc.spaces[key]
    : undefined
  if (entry === undefined || !('activeKey' in entry.fileTabs)) return emptyGroupWorkspaceState()
  return {
    fileTabs: {
      open: entry.fileTabs.open as GroupFileTab[],
      activeKey: entry.fileTabs.activeKey,
    },
    sidePanel: entry.sidePanel as GroupSidePanel | null,
  }
}

export function writeGroupWorkspaceState(
  groupId: string,
  state: GroupWorkspaceState,
  options?: WorkspaceStateStorageArg,
): void {
  const fileTabs = sanitizeGroupFileTabs(state.fileTabs.open, state.fileTabs.activeKey)
  const sidePanel = normalizeGroupSidePanel(state.sidePanel)
  writeSpace(
    groupWorkspaceStateKey(groupId),
    (now) => ({ fileTabs, sidePanel, updatedAt: now }),
    options,
  )
}

export function removeGroupWorkspaceState(
  groupId: string,
  options?: WorkspaceStateStorageArg,
): void {
  removeSpace(groupWorkspaceStateKey(groupId), options)
}

export function readBotWorkspaceState(
  hostId: string,
  botId: string,
  options?: WorkspaceStateStorageArg,
): BotWorkspaceState {
  const storage = resolveStorage(options)
  const doc = readDocWithState(storage).doc
  const key = botWorkspaceStateKey(hostId, botId)
  const entry = doc !== null && Object.prototype.hasOwnProperty.call(doc.spaces, key)
    ? doc.spaces[key]
    : undefined
  if (entry === undefined || !('active' in entry.fileTabs)) return emptyBotWorkspaceState()
  return {
    fileTabs: {
      open: entry.fileTabs.open as string[],
      active: entry.fileTabs.active,
    },
    sidePanel: entry.sidePanel as BotSidePanel | null,
  }
}

export function writeBotWorkspaceState(
  hostId: string,
  botId: string,
  state: BotWorkspaceState,
  options?: WorkspaceStateStorageArg,
): void {
  const fileTabs = sanitizeBotFileTabs(state.fileTabs.open, state.fileTabs.active)
  const sidePanel = normalizeBotSidePanel(state.sidePanel)
  writeSpace(
    botWorkspaceStateKey(hostId, botId),
    (now) => ({ fileTabs, sidePanel, updatedAt: now }),
    options,
  )
}

export function removeBotWorkspaceState(
  hostId: string,
  botId: string,
  options?: WorkspaceStateStorageArg,
): void {
  removeSpace(botWorkspaceStateKey(hostId, botId), options)
}

// ------------------------------------------------------------- reconciliation

/**
 * Drops member file tabs whose member left the room, refreshes the surviving
 * member tabs from the latest member identity, and moves the active tab to the
 * adjacent surviving tab (next first, then previous) when the active one was
 * dropped. Group tabs are always kept.
 */
export function reconcileGroupFileTabs(
  tabs: readonly GroupFileTab[],
  activeKey: string | null,
  members: readonly GroupMemberIdentity[],
): ReconcileGroupFileTabsResult {
  const memberById = new Map<string, GroupMemberIdentity>()
  for (const member of members) {
    if (!memberById.has(member.id)) memberById.set(member.id, member)
  }
  const kept: Array<GroupFileTab | null> = []
  let changed = false
  for (const tab of tabs) {
    if (tab.kind === 'group') {
      kept.push(tab)
      continue
    }
    const member = memberById.get(tab.memberId)
    if (member === undefined) {
      kept.push(null)
      changed = true
      continue
    }
    const memberName = clampName(member.name)
    if (
      tab.memberName === memberName
      && tab.hostId === member.botHostId
      && tab.botId === member.botId
    ) {
      kept.push(tab)
    } else {
      kept.push({
        ...tab,
        memberName,
        hostId: member.botHostId,
        botId: member.botId,
      })
      changed = true
    }
  }
  const open = kept.filter((tab): tab is GroupFileTab => tab !== null)
  let nextActive = activeKey
  if (activeKey !== null) {
    const activeIndex = tabs.findIndex((tab) => tab.key === activeKey)
    if (activeIndex === -1) {
      nextActive = null
      changed = true
    } else if (kept[activeIndex] === null) {
      let replacement: GroupFileTab | null = null
      for (let index = activeIndex + 1; index < kept.length; index += 1) {
        const candidate = kept[index]
        if (candidate !== null && candidate !== undefined) {
          replacement = candidate
          break
        }
      }
      if (replacement === null) {
        for (let index = activeIndex - 1; index >= 0; index -= 1) {
          const candidate = kept[index]
          if (candidate !== null && candidate !== undefined) {
            replacement = candidate
            break
          }
        }
      }
      nextActive = replacement?.key ?? null
      changed = true
    }
  }
  return { open, activeKey: nextActive, changed }
}
