import type { SessionState } from '../../types/session'
import {
  sessionKey,
  sessionPrimaryLabel,
  worktreeKey,
  type WorkbenchSelection,
} from './tree-model'

export type SessionSelection = Extract<WorkbenchSelection, { kind: 'session' }>
export type WorktreeSelection = Extract<WorkbenchSelection, { kind: 'worktree' }>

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

export function activeWorktree(state: WorkspaceTabsState): WorktreeTabs | null {
  if (state.activeWorktreeKey === null) return null
  return state.worktrees[state.activeWorktreeKey] ?? null
}

export function activeTab(state: WorkspaceTabsState): WorkspaceTab | null {
  const worktree = activeWorktree(state)
  if (!worktree?.activeTabKey) return null
  return worktree.tabs.find((tab) => tab.key === worktree.activeTabKey) ?? null
}

