import type { SessionState } from '../../types/session'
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

export interface WorkspaceTab {
  /** The tree's full session key; unique across hosts and worktrees. */
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  sessionId: string
  title: string
  /** Last known lifecycle state. The terminal controller may update this. */
  state: SessionState
  /** Bumped when the terminal must attach to a new incarnation. */
  attachRevision: number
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

function keyForSession(selection: SessionSelection): string {
  return sessionKey(
    selection.host.id,
    selection.repo.id,
    selection.worktree.id,
    selection.session.id,
  )
}

type WorktreeIdentity = Pick<SessionSelection, 'host' | 'repo' | 'worktree'>

function keyForWorktree(selection: WorktreeIdentity): string {
  return worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id)
}

function worktreeFromSelection(
  selection: WorktreeIdentity,
  tabs: WorkspaceTab[] = [],
  activeTabKey: string | null = null,
): WorktreeTabs {
  return {
    key: keyForWorktree(selection),
    hostId: selection.host.id,
    repoId: selection.repo.id,
    worktreeId: selection.worktree.id,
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
  const worktreeKeyValue = keyForWorktree(selection)
  const tabKey = keyForSession(selection)
  const existing = state.worktrees[worktreeKeyValue]
  const existingTab = existing?.tabs.find((tab) => tab.key === tabKey)
  const title = sessionPrimaryLabel(selection.session)

  const tab: WorkspaceTab = existingTab
    ? { ...existingTab, title }
    : {
        key: tabKey,
        hostId: selection.host.id,
        repoId: selection.repo.id,
        worktreeId: selection.worktree.id,
        sessionId: selection.session.id,
        title,
        state: selection.session.state,
        attachRevision: 0,
      }

  const tabs = existingTab
    ? (existing?.tabs ?? []).map((entry) => (entry.key === tabKey ? tab : entry))
    : [...(existing?.tabs ?? []), tab]

  return {
    activeWorktreeKey: worktreeKeyValue,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...(existing ?? worktreeFromSelection(selection)),
        tabs,
        activeTabKey: tabKey,
      },
    },
  }
}

/**
 * Activate a worktree and restore its remembered tab. An unseen worktree gets
 * an empty entry; selecting a worktree never creates session tabs by itself.
 */
export function activateWorktree(
  state: WorkspaceTabsState,
  selection: WorktreeSelection,
): WorkspaceTabsState {
  const worktreeKeyValue = keyForWorktree(selection)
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
        ...(existing ?? worktreeFromSelection(selection)),
        activeTabKey,
      },
    },
  }
}

export function activateTab(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
): { state: WorkspaceTabsState; selectedKey: string } | null {
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree?.tabs.some((tab) => tab.key === tabKey)) return null
  return {
    state: {
      activeWorktreeKey: worktreeKeyValue,
      worktrees: {
        ...state.worktrees,
        [worktreeKeyValue]: { ...worktree, activeTabKey: tabKey },
      },
    },
    selectedKey: tabKey,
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

  const affectsActiveWorkspace = state.activeWorktreeKey === worktreeKeyValue
  const nextSelectionKey = activeClosed && affectsActiveWorkspace
    ? activeTabKey ?? worktreeKeyValue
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

export function setTabState(
  state: WorkspaceTabsState,
  worktreeKeyValue: string,
  tabKey: string,
  nextState: SessionState,
): WorkspaceTabsState {
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree?.tabs.some((tab) => tab.key === tabKey && tab.state !== nextState)) {
    return state
  }
  return {
    ...state,
    worktrees: {
      ...state.worktrees,
      [worktreeKeyValue]: {
        ...worktree,
        tabs: worktree.tabs.map((tab) => (
          tab.key === tabKey ? { ...tab, state: nextState } : tab
        )),
      },
    },
  }
}

function worktreeKeyForSession(selection: SessionSelection): string {
  return worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id)
}

function tabKeyForSession(selection: SessionSelection): string {
  return sessionKey(
    selection.host.id,
    selection.repo.id,
    selection.worktree.id,
    selection.session.id,
  )
}

export function findSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTab | null {
  const worktree = state.worktrees[worktreeKeyForSession(selection)]
  if (!worktree) return null
  const tabKey = tabKeyForSession(selection)
  return worktree.tabs.find((tab) => tab.key === tabKey) ?? null
}

/** Update a tab's title/state from a returned session snapshot. */
export function syncTabFromSession(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKeyForSession(selection)
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree) return state
  const tabKey = tabKeyForSession(selection)
  const title = sessionPrimaryLabel(selection.session)
  const nextState = selection.session.state
  let changed = false
  const tabs = worktree.tabs.map((tab) => {
    if (tab.key !== tabKey || (tab.title === title && tab.state === nextState)) return tab
    changed = true
    return { ...tab, title, state: nextState }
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

/** Ask the terminal pane to dispose and attach to the new incarnation. */
export function bumpTabAttachRevision(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): WorkspaceTabsState {
  const worktreeKeyValue = worktreeKeyForSession(selection)
  const worktree = state.worktrees[worktreeKeyValue]
  if (!worktree) return state
  const tabKey = tabKeyForSession(selection)
  let changed = false
  const tabs = worktree.tabs.map((tab) => {
    if (tab.key !== tabKey) return tab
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
  const existed = findSessionTab(state, selection) !== null
  let next = openSessionTab(state, selection)
  next = syncTabFromSession(next, selection)
  if (existed && options.bumpAttach && selection.session.state === 'live') {
    next = bumpTabAttachRevision(next, selection)
  }
  return next
}

export function closeSessionTab(
  state: WorkspaceTabsState,
  selection: SessionSelection,
): CloseTabResult {
  const worktreeKeyValue = worktreeKeyForSession(selection)
  const worktree = state.worktrees[worktreeKeyValue]
  const tabKey = tabKeyForSession(selection)
  if (!worktree?.tabs.some((tab) => tab.key === tabKey)) {
    return { state, activeClosed: false, nextSelectionKey: null }
  }
  return closeTab(state, worktreeKeyValue, tabKey)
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

