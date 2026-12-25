import type { Session, SessionKind, SessionState } from '@shared/client/types/session'
import {
  hostKey,
  repoKey,
  sessionKey,
  sessionPrimaryLabel,
  worktreeKey,
  type SessionSelection,
  type WorkbenchSelection,
  type WorktreeSelection,
} from './tree-model'

export type { SessionSelection, WorktreeSelection } from './tree-model'

export interface SessionWorkspaceTab {
  kind: 'session'
  /** The tree's full session key; unique across hosts and worktrees. */
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  sessionId: string
  title: string
  /** Absolute worktree root when known; resolves terminal file links. */
  worktreePath?: string
  /** Chat sessions render a transcript pane; terminal sessions attach a PTY. */
  sessionKind?: SessionKind
  /** Last known lifecycle state. The terminal controller may update this. */
  state: SessionState
  /** Bumped when the terminal must attach to a new incarnation. */
  attachRevision: number
}

export interface FileWorkspaceTab {
  kind: 'file'
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  path: string
  title: string
  /** A single-click preview can be replaced by the next preview. */
  preview: boolean
  /** Pinned tabs survive preview replacement and close-all. */
  pinned: boolean
  /** Last requested 1-based line (Quick Open / search). */
  gotoLine?: number
}

export interface DiffWorkspaceTab {
  kind: 'diff'
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  path: string
  oldPath?: string
  /** Working-tree diff scope; revision diffs leave this unset. */
  scope?: 'staged' | 'unstaged' | 'untracked' | 'conflict'
  /** Revision compared against (a commit OID or the empty tree). */
  from: string
  /** Revision being shown. */
  to: string
  /** Short label for the target revision (commit short OID). */
  revisionLabel?: string
  title: string
}

export interface ReviewWorkspaceTab {
  kind: 'review'
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  title: string
}

export type WorkspaceTab =
  | SessionWorkspaceTab
  | FileWorkspaceTab
  | DiffWorkspaceTab
  | ReviewWorkspaceTab

export interface WorktreeTabIdentity {
  hostId: string
  repoId: string
  worktreeId: string
}

export interface SessionTabIdentity extends WorktreeTabIdentity {
  sessionId: string
}

export interface WorktreeTabs {
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  tabs: WorkspaceTab[]
  activeTabKey: string | null
}

export interface WorkspaceTabsState {
  activeWorktreeKey: string | null
  worktrees: Record<string, WorktreeTabs>
}

export interface CloseTabResult {
  state: WorkspaceTabsState
  activeClosed: boolean
  /** Tree key to select, or null when the tree selection should not move. */
  nextSelectionKey: string | null
}

export type CenterAction =
  | { kind: 'open-session'; selection: SessionSelection }
  | { kind: 'activate-worktree'; selection: WorktreeSelection }

export function createWorkspaceTabsState(): WorkspaceTabsState {
  return { activeWorktreeKey: null, worktrees: {} }
}

/**
 * The tree's center rules in one pure place: sessions open tabs, worktrees
 * activate their existing tabs, and hosts/repos/null leave the center alone.
 */
export function centerActionForSelection(
  selection: WorkbenchSelection | null,
): CenterAction | null {
  if (selection === null) return null
  if (selection.kind === 'session') {
    return { kind: 'open-session', selection }
  }
  if (selection.kind === 'worktree') {
    return { kind: 'activate-worktree', selection }
  }
  return null
}

export function fileTabKey(identity: WorktreeTabIdentity, path: string): string {
  return `file:${identity.hostId}:${identity.repoId}:${identity.worktreeId}:${encodeURIComponent(path)}`
}

export function diffTabKey(
  identity: WorktreeTabIdentity,
  from: string,
  to: string,
  path: string,
  scope?: string,
): string {
  const revision = scope === undefined ? `${from}:${to}` : `working:${scope}`
  return `diff:${identity.hostId}:${identity.repoId}:${identity.worktreeId}:${revision}:${encodeURIComponent(path)}`
}

export function reviewTabKey(identity: WorktreeTabIdentity): string {
  return `review:${identity.hostId}:${identity.repoId}:${identity.worktreeId}`
}

/** Open or focus the worktree's combined "All changes" review tab. */
export function openReviewTab(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const tabKey = reviewTabKey(identity)
  const existing = state.worktrees[worktreeKeyValue]
  const existingTab = existing?.tabs.find((tab) => tab.key === tabKey)
  const tab: ReviewWorkspaceTab = existingTab?.kind === 'review'
    ? existingTab
    : {
        kind: 'review',
        key: tabKey,
        hostId: identity.hostId,
        repoId: identity.repoId,
        worktreeId: identity.worktreeId,
        title: 'All changes',
      }
  const tabs = existingTab
    ? (existing?.tabs ?? []).map((entry) => (entry.key === tabKey ? tab : entry))
    : [...(existing?.tabs ?? []), tab]
  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromIdentity(identity)),
        tabs,
        activeTabKey: tabKey,
      },
    },
  }
}

function worktreeFromIdentity(
  identity: WorktreeTabIdentity,
  tabs: WorkspaceTab[] = [],
  activeTabKey: string | null = null,
): WorktreeTabs {
  return {
    key: worktreeKey(identity.hostId, identity.repoId, identity.worktreeId),
    hostId: identity.hostId,
    repoId: identity.repoId,
    worktreeId: identity.worktreeId,
    tabs,
    activeTabKey,
  }
}

/**
 * Open or focus one session tab. New tabs append in open order; an existing
 * tab keeps its position and its terminal-updated state, while refreshing its
 * title from the latest tree selection.
 */
export function openSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTabsState {
  return openSessionTabFromIdentity(
    state,
    {
      hostId: selection.host.id,
      repoId: selection.repo.id,
      worktreeId: selection.worktree.id,
      sessionId: selection.session.id,
    },
    selection.session,
    selection.worktree.path,
  )
}

/** Open or focus one session tab from ids plus a session snapshot. */
export function openSessionTabFromIdentity(
  state: WorkspaceTabsState,
  identity: SessionTabIdentity,
  session: Session,
  worktreePath?: string,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const tabKey = sessionKey(
    identity.hostId,
    identity.repoId,
    identity.worktreeId,
    identity.sessionId,
  )
  const existing = state.worktrees[worktreeKeyValue]
  const existingTab = existing?.tabs.find((tab) => tab.key === tabKey)
  const title = sessionPrimaryLabel(session)

  const existingSession = existingTab?.kind === 'session' ? existingTab : undefined
  const resolvedWorktreePath = worktreePath !== undefined && worktreePath !== ''
    ? worktreePath
    : existingSession?.worktreePath
  const tab: WorkspaceTab = existingSession
    ? {
        ...existingSession,
        title,
        sessionKind: session.kind ?? existingSession.sessionKind ?? 'terminal',
        ...(resolvedWorktreePath === undefined ? {} : { worktreePath: resolvedWorktreePath }),
      }
    : {
        kind: 'session',
        key: tabKey,
        hostId: identity.hostId,
        repoId: identity.repoId,
        worktreeId: identity.worktreeId,
        sessionId: identity.sessionId,
        title,
        sessionKind: session.kind ?? 'terminal',
        state: session.state,
        attachRevision: 0,
        ...(resolvedWorktreePath === undefined ? {} : { worktreePath: resolvedWorktreePath }),
      }

  const tabs = existingTab
    ? (existing?.tabs ?? []).map((entry) => (entry.key === tabKey ? tab : entry))
    : [...(existing?.tabs ?? []), tab]

  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromIdentity(identity)),
        tabs,
        activeTabKey: tabKey,
      },
    },
  }
}

/**
 * Open or focus one read-only file tab. The file browser lives in the right
 * inspector; each clicked file becomes a center tab keyed by its path.
 */
export function openFileTab(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
  path: string,
  options: { preview?: boolean; line?: number | null } = {},
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const tabKey = fileTabKey(identity, path)
  const existing = state.worktrees[worktreeKeyValue]
  const existingTab = existing?.tabs.find((tab) => tab.key === tabKey)
  const title = path.split('/').filter(Boolean).pop() ?? path
  const preview = options.preview === true
  const gotoLine = options.line ?? undefined
  const tab: FileWorkspaceTab = existingTab?.kind === 'file'
    ? {
        ...existingTab,
        title,
        preview: preview ? existingTab.preview : false,
        pinned: preview ? existingTab.pinned : true,
        ...(gotoLine === undefined ? {} : { gotoLine }),
      }
    : {
        kind: 'file',
        key: tabKey,
        hostId: identity.hostId,
        repoId: identity.repoId,
        worktreeId: identity.worktreeId,
        path,
        title,
        preview,
        pinned: !preview,
        ...(gotoLine === undefined ? {} : { gotoLine }),
      }
  let tabs = existingTab
    ? (existing?.tabs ?? []).map((entry) => (entry.key === tabKey ? tab : entry))
    : [...(existing?.tabs ?? []), tab]
  if (preview) {
    // One preview tab per worktree: the new preview replaces the old clean one.
    tabs = tabs.filter((entry) =>
      entry.key === tabKey || entry.kind !== 'file' || !entry.preview)
  }
  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromIdentity(identity)),
        tabs,
        activeTabKey: tabKey,
      },
    },
  }
}

export interface OpenDiffInput {
  from: string
  to: string
  path: string
  oldPath?: string
  scope?: DiffWorkspaceTab['scope']
  revisionLabel?: string
  title?: string
}

/** Open or focus a read-only diff tab for one revision comparison. */
export function openDiffTab(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
  input: OpenDiffInput,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const tabKey = diffTabKey(identity, input.from, input.to, input.path, input.scope)
  const existing = state.worktrees[worktreeKeyValue]
  const existingTab = existing?.tabs.find((tab) => tab.key === tabKey)
  const title = input.title
    ?? `${input.path.split('/').filter(Boolean).pop() ?? input.path}${
      input.scope !== undefined
        ? ` (${input.scope})`
        : input.revisionLabel ? ` (${input.revisionLabel})` : ''
    }`
  const tab: DiffWorkspaceTab = existingTab?.kind === 'diff'
    ? { ...existingTab, title }
    : {
        kind: 'diff',
        key: tabKey,
        hostId: identity.hostId,
        repoId: identity.repoId,
        worktreeId: identity.worktreeId,
        path: input.path,
        ...(input.oldPath ? { oldPath: input.oldPath } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        from: input.from,
        to: input.to,
        ...(input.revisionLabel ? { revisionLabel: input.revisionLabel } : {}),
        title,
      }
  const tabs = existingTab
    ? (existing?.tabs ?? []).map((entry) => (entry.key === tabKey ? tab : entry))
    : [...(existing?.tabs ?? []), tab]
  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromIdentity(identity)),
        tabs,
        activeTabKey: tabKey,
      },
    },
  }
}

/** Pin a preview tab; it no longer yields to the next preview. */
export function pinFileTab(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
): WorkspaceTabsState {
  const worktree = state.worktrees[worktreeKeyValue]
  if (worktree === undefined) return state
  let changed = false
  const tabs = worktree.tabs.map((tab) => {
    if (tab.key !== tabKey || tab.kind !== 'file' || !tab.preview) return tab
    changed = true
    return { ...tab, preview: false, pinned: true }
  })
  if (!changed) return state
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: { ...worktree, tabs },
    },
  }
}

/**
 * Follow a rename of a file or directory: open tabs under the old path move to
 * the new key/path. Tabs that would collide with an already-open destination
 * are dropped in favor of the existing tab.
 */
export function renameFilePaths(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
  from: string,
  to: string,
): WorkspaceTabsState {
  const key = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const worktree = state.worktrees[key]
  if (worktree === undefined) return state
  let activeTabKey = worktree.activeTabKey
  const renamed: WorkspaceTab[] = []
  for (const tab of worktree.tabs) {
    if (tab.kind !== 'file' || (tab.path !== from && !tab.path.startsWith(`${from}/`))) {
      renamed.push(tab)
      continue
    }
    const suffix = tab.path.slice(from.length)
    const path = `${to}${suffix}`
    const tabKey = fileTabKey(identity, path)
    if (activeTabKey === tab.key) activeTabKey = tabKey
    renamed.push({ ...tab, key: tabKey, path, title: path.split('/').filter(Boolean).pop() ?? path })
  }
  const seen = new Set<string>()
  const tabs = renamed.filter((tab) => {
    if (seen.has(tab.key)) return false
    seen.add(tab.key)
    return true
  })
  if (activeTabKey !== null && !tabs.some((tab) => tab.key === activeTabKey)) {
    activeTabKey = tabs[0]?.key ?? null
  }
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [key]: { ...worktree, tabs, activeTabKey },
    },
  }
}

/**
 * Close every file tab under the given paths (a file or a deleted directory).
 * The next active tab is the nearest surviving tab to the right, then left.
 */
export function closeFilePaths(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
  paths: string[],
): {
  state: WorkspaceTabsState
  activeClosed: boolean
  nextSelectionKey: string | null
} {
  const key = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const worktree = state.worktrees[key]
  if (worktree === undefined) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  const removed = (tab: WorkspaceTab): boolean =>
    tab.kind === 'file' &&
    paths.some((path) => tab.path === path || tab.path.startsWith(`${path}/`))
  const activeIndex = worktree.tabs.findIndex((tab) => tab.key === worktree.activeTabKey)
  const activeClosed = activeIndex !== -1 && removed(worktree.tabs[activeIndex] as WorkspaceTab)
  const tabs = worktree.tabs.filter((tab) => !removed(tab))
  let activeTabKey = worktree.activeTabKey
  if (activeClosed) {
    let next: WorkspaceTab | undefined
    for (let index = activeIndex; index < worktree.tabs.length; index += 1) {
      const candidate = worktree.tabs[index]
      if (candidate !== undefined && !removed(candidate)) {
        next = candidate
        break
      }
    }
    if (next === undefined) {
      for (let index = activeIndex - 1; index >= 0; index -= 1) {
        const candidate = worktree.tabs[index]
        if (candidate !== undefined && !removed(candidate)) {
          next = candidate
          break
        }
      }
    }
    activeTabKey = next?.key ?? null
  }
  const nextState: WorkspaceTabsState = {
    ...state,
    worktrees: {
      ...state.worktrees,
      [key]: { ...worktree, tabs, activeTabKey },
    },
  }
  return {
    state: nextState,
    activeClosed,
    nextSelectionKey: activeTabKey ?? (activeClosed ? key : null),
  }
}

/** Snapshot of file tabs that can be restored after a reload. */
export interface RestorableFileTabs {
  activeWorktreeKey: string | null
  worktrees: Record<string, { tabs: FileWorkspaceTab[]; activeTabKey: string | null }>
}

export function restoreFileTabs(
  state: WorkspaceTabsState,
  snapshot: RestorableFileTabs,
): WorkspaceTabsState {
  const worktrees = { ...state.worktrees }
  for (const [key, entry] of Object.entries(snapshot.worktrees)) {
    const existing = worktrees[key]
    if (existing !== undefined && existing.tabs.length > 0) continue
    worktrees[key] = {
      key,
      hostId: entry.tabs[0]?.hostId ?? existing?.hostId ?? '',
      repoId: entry.tabs[0]?.repoId ?? existing?.repoId ?? '',
      worktreeId: entry.tabs[0]?.worktreeId ?? existing?.worktreeId ?? '',
      tabs: entry.tabs,
      activeTabKey: entry.activeTabKey,
    }
  }
  // Never replace a worktree the user already activated after the snapshot was
  // written; only seed it on a fresh load with no active worktree yet.
  const activeWorktreeKey = state.activeWorktreeKey === null
    && snapshot.activeWorktreeKey !== null
    && worktrees[snapshot.activeWorktreeKey] !== undefined
    ? snapshot.activeWorktreeKey
    : state.activeWorktreeKey
  return { ...state, activeWorktreeKey, worktrees }
}

/**
 * Activate a worktree and restore its remembered tab. An unseen worktree gets
 * an empty entry; selecting a worktree never creates session tabs by itself.
 */
export function activateWorktree(
  state: WorkspaceTabsState,
  selection: WorktreeSelection,
): WorkspaceTabsState {
  return activateWorktreeIdentity(state, {
    hostId: selection.host.id,
    repoId: selection.repo.id,
    worktreeId: selection.worktree.id,
  })
}

/** Activate a worktree when only its IDs are known (e.g. the inspector). */
export function activateWorktreeIdentity(
  state: WorkspaceTabsState,
  identity: WorktreeTabIdentity,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const existing = state.worktrees[worktreeKeyValue]
  const tabs = existing?.tabs ?? []
  const remembered = existing?.activeTabKey
  const activeTabKey = remembered && tabs.some((tab) => tab.key === remembered)
    ? remembered
    : tabs[0]?.key ?? null

  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromIdentity(identity)),
        activeTabKey,
      },
    },
  }
}

/**
 * Move a tab to a new index without changing which tab is active. The tree
 * selection is independent of tab order, so this only touches the tab list.
 */
export function reorderTab(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
  toIndex: number,
): WorkspaceTabsState {
  const worktree = state.worktrees[worktreeKeyValue]
  const fromIndex = worktree?.tabs.findIndex((tab) => tab.key === tabKey) ?? -1
  if (!worktree || fromIndex < 0) return state
  const targetIndex = Math.max(0, Math.min(Math.round(toIndex), worktree.tabs.length - 1))
  if (targetIndex === fromIndex) return state
  const tabs = [...worktree.tabs]
  const [moved] = tabs.splice(fromIndex, 1)
  if (!moved) return state
  tabs.splice(targetIndex, 0, moved)
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: { ...worktree, tabs },
    },
  }
}

export function activateTab(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
): { state: WorkspaceTabsState; selectedKey: string } | null {
  const worktree = state.worktrees[worktreeKeyValue]
  const tab = worktree?.tabs.find((entry) => entry.key === tabKey)
  if (!worktree || !tab) return null
  return {
    state: {
      activeWorktreeKey: worktreeKeyValue,
      worktrees: {
        ...state.worktrees,
        [worktreeKeyValue]: { ...worktree, activeTabKey: tabKey },
      },
    },
    selectedKey: tab.kind === 'session' ? tabKey : worktreeKeyValue,
  }
}

/**
 * Close a tab view. The session keeps running; this only removes the tab.
 * Closing the active tab activates the same-index right neighbour, else the
 * previous tab, else the worktree's empty state.
 */
export function closeTab(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
): CloseTabResult {
  const worktree = state.worktrees[worktreeKeyValue]
  const index = worktree?.tabs.findIndex((tab) => tab.key === tabKey) ?? -1
  if (!worktree || index < 0) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }

  const activeClosed = worktree.activeTabKey === tabKey
  const tabs = worktree.tabs.filter((tab) => tab.key !== tabKey)
  const activeTabKey = activeClosed
    ? tabs[index]?.key ?? tabs[index - 1]?.key ?? null
    : worktree.activeTabKey
  const nextTab = activeTabKey === null
    ? null
    : tabs.find((tab) => tab.key === activeTabKey) ?? null

  const affectsActiveWorkspace = state.activeWorktreeKey === worktreeKeyValue
  const nextSelectionKey = activeClosed && affectsActiveWorkspace
    ? nextTab === null
      ? worktreeKeyValue
      : nextTab.kind === 'session'
        ? nextTab.key
        : worktreeKeyValue
    : null

  return {
    state: {
      ...state,
      worktrees: {
        ...state.worktrees,
        [worktreeKeyValue]: { ...worktree, tabs, activeTabKey },
      },
    },
    activeClosed,
    nextSelectionKey,
  }
}

/**
 * Close several tab views at once. When the active tab is among them, prefer
 * `options.activeTabKey` (the tab the menu was opened on), then the nearest
 * surviving tab to the right, then to the left.
 */
export function closeTabs(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKeys: readonly string[],
  options: { activeTabKey?: string | null } = {},
): CloseTabResult {
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree || tabKeys.length === 0) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }

  const removing = new Set(tabKeys)
  const tabs = worktree.tabs.filter((tab) => !removing.has(tab.key))
  if (tabs.length === worktree.tabs.length) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }

  const activeTabKey = worktree.activeTabKey
  const activeClosed = activeTabKey !== null && removing.has(activeTabKey)
  const activeIndex = activeTabKey === null
    ? -1
    : worktree.tabs.findIndex((tab) => tab.key === activeTabKey)
  const preferredKey = options.activeTabKey
  const preferred = preferredKey !== undefined && preferredKey !== null && !removing.has(preferredKey)
    ? tabs.find((tab) => tab.key === preferredKey)
    : undefined

  let nextActiveTab = preferred
  if (activeClosed && nextActiveTab === undefined) {
    for (let index = activeIndex; index < worktree.tabs.length; index += 1) {
      const candidate = worktree.tabs[index]
      if (candidate !== undefined && !removing.has(candidate.key)) {
        nextActiveTab = candidate
        break
      }
    }
  }
  if (activeClosed && nextActiveTab === undefined) {
    for (let index = activeIndex - 1; index >= 0; index -= 1) {
      const candidate = worktree.tabs[index]
      if (candidate !== undefined && !removing.has(candidate.key)) {
        nextActiveTab = candidate
        break
      }
    }
  }

  const nextActiveKey = activeClosed ? nextActiveTab?.key ?? null : activeTabKey
  const affectsActiveWorkspace = state.activeWorktreeKey === worktreeKeyValue
  const nextSelectionKey = activeClosed && affectsActiveWorkspace
    ? nextActiveTab === undefined
      ? worktreeKeyValue
      : nextActiveTab.kind === 'session'
        ? nextActiveTab.key
        : worktreeKeyValue
    : null

  return {
    state: {
      ...state,
      worktrees: {
        ...state.worktrees,
        [worktreeKeyValue]: { ...worktree, tabs, activeTabKey: nextActiveKey },
      },
    },
    activeClosed,
    nextSelectionKey,
  }
}

export function setTabState(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
  nextState: SessionState,
): WorkspaceTabsState {
  const worktree = state.worktrees[worktreeKeyValue]
  const target = worktree?.tabs.find((tab) => tab.key === tabKey)
  if (!worktree || !target || target.kind !== 'session' || target.state === nextState) {
    return state
  }
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...worktree,
        tabs: worktree.tabs.map((tab) => (
          tab.key === tabKey && tab.kind === 'session'
            ? { ...tab, state: nextState }
            : tab
        )),
      },
    },
  }
}

function identityForSession(selection: SessionSelection): SessionTabIdentity {
  return {
    hostId: selection.host.id,
    repoId: selection.repo.id,
    worktreeId: selection.worktree.id,
    sessionId: selection.session.id,
  }
}

export function findSessionTabByIdentity(
  state: WorkspaceTabsState,
  identity: SessionTabIdentity,
): SessionWorkspaceTab | null {
  const worktree = state.worktrees[
    worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  ]
  if (!worktree) return null
  const tabKey = sessionKey(
    identity.hostId,
    identity.repoId,
    identity.worktreeId,
    identity.sessionId,
  )
  const tab = worktree.tabs.find((entry) => entry.key === tabKey)
  return tab?.kind === 'session' ? tab : null
}

export function findSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): SessionWorkspaceTab | null {
  return findSessionTabByIdentity(state, identityForSession(selection))
}

/**
 * Apply a returned session snapshot to an open tab. `ensureOpen` also creates
 * and focuses the tab; `bumpAttach` remounts an existing terminal when the new
 * incarnation is live.
 */
export function applySessionSnapshot(
  state: WorkspaceTabsState,
  identity: SessionTabIdentity,
  session: Session,
  options: { bumpAttach?: boolean; ensureOpen?: boolean } = {},
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const worktree = state.worktrees[worktreeKeyValue]
  const tabKey = sessionKey(
    identity.hostId,
    identity.repoId,
    identity.worktreeId,
    identity.sessionId,
  )
  const existing = worktree?.tabs.find(
    (entry): entry is SessionWorkspaceTab => entry.kind === 'session' && entry.key === tabKey,
  )
  if (existing === undefined || worktree === undefined) {
    return options.ensureOpen === true
      ? openSessionTabFromIdentity(state, identity, session)
      : state
  }

  const title = sessionPrimaryLabel(session)
  const bump = options.bumpAttach === true
    && (session.state === 'live' || session.state === 'starting')
  const nextTab: SessionWorkspaceTab = {
    ...existing,
    title,
    sessionKind: session.kind ?? existing.sessionKind ?? 'terminal',
    state: session.state,
    attachRevision: bump ? existing.attachRevision + 1 : existing.attachRevision,
  }
  if (
    nextTab.title === existing.title
    && nextTab.state === existing.state
    && nextTab.attachRevision === existing.attachRevision
    && options.ensureOpen !== true
  ) {
    return state
  }
  return {
    ...state,
    activeWorktreeKey: options.ensureOpen === true ? worktreeKeyValue : state.activeWorktreeKey,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...worktree,
        tabs: worktree.tabs.map((entry) => (entry.key === tabKey ? nextTab : entry)),
        activeTabKey: options.ensureOpen === true ? tabKey : worktree.activeTabKey,
      },
    },
  }
}

/** Update a tab's title/state from a returned session snapshot. */
export function syncTabFromSession(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTabsState {
  return applySessionSnapshot(state, identityForSession(selection), selection.session)
}

/** Ask the terminal pane to dispose and attach to the new incarnation. */
export function bumpTabAttachRevision(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTabsState {
  return bumpSessionAttachByIdentity(state, identityForSession(selection))
}

function bumpSessionAttachByIdentity(
  state: WorkspaceTabsState,
  identity: SessionTabIdentity,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree) return state
  const tabKey = sessionKey(
    identity.hostId,
    identity.repoId,
    identity.worktreeId,
    identity.sessionId,
  )
  let changed = false
  const tabs = worktree.tabs.map((tab) => {
    if (tab.kind !== 'session' || tab.key !== tabKey) return tab
    changed = true
    return { ...tab, attachRevision: tab.attachRevision + 1 }
  })
  if (!changed) return state
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: { ...worktree, tabs },
    },
  }
}

/**
 * Open/activate the session tab and synchronize it with a relaunch response.
 * A brand-new tab mounts a fresh terminal; an existing tab is remounted only
 * when the server says the new incarnation is live.
 */
export function relaunchSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
  options: { bumpAttach: boolean } = { bumpAttach: false },
): WorkspaceTabsState {
  return applySessionSnapshot(state, identityForSession(selection), selection.session, {
    bumpAttach: options.bumpAttach,
    ensureOpen: true,
  })
}

export function closeSessionTabByIdentity(
  state: WorkspaceTabsState,
  identity: SessionTabIdentity,
): CloseTabResult {
  const worktreeKeyValue = worktreeKey(identity.hostId, identity.repoId, identity.worktreeId)
  const worktree = state.worktrees[worktreeKeyValue]
  const tabKey = sessionKey(
    identity.hostId,
    identity.repoId,
    identity.worktreeId,
    identity.sessionId,
  )
  if (!worktree?.tabs.some((tab) => tab.key === tabKey)) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  return closeTab(state, worktreeKeyValue, tabKey)
}

export function closeSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): CloseTabResult {
  return closeSessionTabByIdentity(state, identityForSession(selection))
}

/** Close every tab in a removed worktree. */
export function closeWorktreeTabs(
  state: WorkspaceTabsState,
  hostId: string,
  repoId: string,
  worktreeId: string,
): CloseTabResult {
  const key = worktreeKey(hostId, repoId, worktreeId)
  if (state.worktrees[key] === undefined) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  const activeClosed = state.activeWorktreeKey === key
  const next: WorkspaceTabsState = {
    activeWorktreeKey: activeClosed ? null : state.activeWorktreeKey,
    worktrees: { ...state.worktrees },
  }
  delete next.worktrees[key]
  return {
    state: next,
    activeClosed,
    nextSelectionKey: activeClosed ? repoKey(hostId, repoId) : null,
  }
}

/** Close every tab belonging to a removed repository. */
export function closeRepoTabs(
  state: WorkspaceTabsState,
  hostId: string,
  repoId: string,
): CloseTabResult {
  const removedKeys = new Set(
    Object.entries(state.worktrees)
      .filter(([, worktree]) => worktree.hostId === hostId && worktree.repoId === repoId)
      .map(([key]) => key),
  )
  if (removedKeys.size === 0) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  const activeClosed =
    state.activeWorktreeKey !== null && removedKeys.has(state.activeWorktreeKey)
  const worktrees = { ...state.worktrees }
  for (const key of removedKeys) delete worktrees[key]
  return {
    state: {
      activeWorktreeKey: activeClosed ? null : state.activeWorktreeKey,
      worktrees,
    },
    activeClosed,
    nextSelectionKey: activeClosed ? hostKey(hostId) : null,
  }
}

/** Close every tab belonging to a revoked host. */
export function closeHostTabs(
  state: WorkspaceTabsState,
  hostId: string,
): CloseTabResult {
  const entries = Object.entries(state.worktrees).filter(
    ([, worktree]) => worktree.hostId === hostId,
  )
  if (entries.length === 0) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  const removedKeys = new Set(entries.map(([key]) => key))
  const activeClosed =
    state.activeWorktreeKey !== null && removedKeys.has(state.activeWorktreeKey)
  const worktrees = { ...state.worktrees }
  for (const key of removedKeys) delete worktrees[key]
  return {
    state: {
      activeWorktreeKey: activeClosed ? null : state.activeWorktreeKey,
      worktrees,
    },
    activeClosed,
    nextSelectionKey: null,
  }
}

export function activeWorktree(state: WorkspaceTabsState): WorktreeTabs | null {
  if (state.activeWorktreeKey === null) return null
  return state.worktrees[state.activeWorktreeKey] ?? null
}

export function activeTab(state: WorkspaceTabsState): WorkspaceTab | null {
  const worktree = activeWorktree(state)
  if (!worktree?.activeTabKey) return null
  return worktree.tabs.find((tab) => tab.key === worktree.activeTabKey) ?? null
}

