import { useCallback, useState } from 'react'
import type { Session, SessionState } from '@shared/client/types/session'
import {
  sessionKey,
  type SessionSelection,
  type WorkbenchSelection,
} from './tree-model'
import {
  activateTab as activateTabInState,
  activateWorktree as activateWorktreeInState,
  activateWorktreeIdentity as activateWorktreeIdentityInState,
  applySessionSnapshot as applySessionSnapshotInState,
  centerActionForSelection,
  closeHostTabs as closeHostTabsInState,
  closeFilePaths as closeFilePathsInState,
  closeRepoTabs as closeRepoTabsInState,
  closeSessionTab as closeSessionTabInState,
  closeSessionTabByIdentity as closeSessionTabByIdentityInState,
  closeTab as closeTabInState,
  closeTabs as closeTabsInState,
  closeWorktreeTabs as closeWorktreeTabsInState,
  createWorkspaceTabsState,
  openDiffTab,
  openFileTab,
  openReviewTab,
  openSessionTab,
  pinFileTab,
  relaunchSessionTab,
  renameFilePaths as renameFilePathsInState,
  reorderTab as reorderTabInState,
  restoreFileTabs as restoreFileTabsInState,
  setTabState as setTabStateInState,
  syncTabFromSession,
  type CloseTabResult,
  type OpenDiffInput,
  type RestorableFileTabs,
  type SessionTabIdentity,
  type WorktreeTabIdentity,
  type WorkspaceTabsState,
} from './workspace-tabs'

export interface WorkspaceTabsController {
  state: WorkspaceTabsState
  handleTreeSelection: (selection: WorkbenchSelection | null) => void
  /** Activate a worktree by ID without creating a tab. */
  activateWorktree: (identity: WorktreeTabIdentity) => void
  /** Open or focus one file tab. */
  openFile: (
    identity: WorktreeTabIdentity,
    path: string,
    options?: { preview?: boolean; line?: number | null },
  ) => void
  /** Open or focus a read-only revision diff tab. */
  openDiff: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  /** Open or focus the combined "All changes" review tab. */
  openReview: (identity: WorktreeTabIdentity) => void
  /** Pin a preview tab so the next preview does not replace it. */
  pinTab: (worktreeKey: string, tabKey: string) => void
  /** Move open file tabs after a rename/move in the tree. */
  renameFile: (identity: WorktreeTabIdentity, from: string, to: string) => void
  /** Close open file tabs under deleted paths. */
  closeFilesUnder: (
    identity: WorktreeTabIdentity,
    paths: string[],
  ) => { activeClosed: boolean; nextSelectionKey: string | null }
  activateTab: (worktreeKey: string, tabKey: string) => string | null
  /** Move a tab within its worktree's tab strip. */
  reorderTab: (worktreeKey: string, tabKey: string, toIndex: number) => void
  closeTab: (
    worktreeKey: string,
    tabKey: string,
  ) => Omit<CloseTabResult, 'state'>
  /** Close several tab views, preferring `activeTabKey` as the fallback. */
  closeTabs: (
    worktreeKey: string,
    tabKeys: string[],
    activeTabKey?: string | null,
  ) => Omit<CloseTabResult, 'state'>
  setTabState: (
    worktreeKey: string,
    tabKey: string,
    nextState: SessionState,
  ) => void
  /** Update an open tab from a stopped/renamed session snapshot. */
  syncSession: (selection: SessionSelection) => void
  /** Apply a session snapshot by identity, optionally opening/focusing the tab. */
  applySessionSnapshot: (
    identity: SessionTabIdentity,
    session: Session,
    options?: { bumpAttach?: boolean; ensureOpen?: boolean },
  ) => void
  /** Close the session's tab by identity, returning the shell's next selection. */
  closeSessionByIdentity: (
    identity: SessionTabIdentity,
  ) => Omit<CloseTabResult, 'state'>
  /** Open/activate a relaunched session and remount its terminal when needed. */
  relaunchSession: (selection: SessionSelection) => string
  /** Close the session's tab, returning the shell's next selection. */
  removeSession: (selection: SessionSelection) => Omit<CloseTabResult, 'state'>
  /** Close all tabs for a removed worktree. */
  removeWorktree: (
    hostId: string,
    repoId: string,
    worktreeId: string,
  ) => Omit<CloseTabResult, 'state'>
  /** Close all tabs for a removed repository. */
  removeRepo: (hostId: string, repoId: string) => Omit<CloseTabResult, 'state'>
  /** Close all tabs for a revoked host. */
  removeHost: (hostId: string) => Omit<CloseTabResult, 'state'>
  /** Restore file tabs from hot-exit storage. */
  restoreFileTabs: (snapshot: RestorableFileTabs) => void
}

/**
 * Tab state lives above the Settings conditional so hiding the workbench never
 * disposes a terminal. Actions stay synchronous from the caller's point of
 * view: tab activation and close return the tree key the shell should select.
 */
export function useWorkspaceTabs(): WorkspaceTabsController {
  const [state, setState] = useState<WorkspaceTabsState>(createWorkspaceTabsState)

  const handleTreeSelection = useCallback((selection: WorkbenchSelection | null): void => {
    const action = centerActionForSelection(selection)
    if (!action) return
    if (action.kind === 'open-session') {
      setState((current) => openSessionTab(current, action.selection))
      return
    }
    setState((current) => activateWorktreeInState(current, action.selection))
  }, [])

  const activateWorktreeByIdentity = useCallback((identity: WorktreeTabIdentity): void => {
    setState((current) => activateWorktreeIdentityInState(current, identity))
  }, [])

  const openFile = useCallback((
    identity: WorktreeTabIdentity,
    path: string,
    options?: { preview?: boolean; line?: number | null },
  ): void => {
    setState((current) => openFileTab(current, identity, path, options))
  }, [])

  const pinTab = useCallback((worktreeKey: string, tabKey: string): void => {
    setState((current) => pinFileTab(current, worktreeKey, tabKey))
  }, [])

  const openDiff = useCallback((identity: WorktreeTabIdentity, input: OpenDiffInput): void => {
    setState((current) => openDiffTab(current, identity, input))
  }, [])

  const openReview = useCallback((identity: WorktreeTabIdentity): void => {
    setState((current) => openReviewTab(current, identity))
  }, [])

  const renameFile = useCallback((
    identity: WorktreeTabIdentity,
    from: string,
    to: string,
  ): void => {
    setState((current) => renameFilePathsInState(current, identity, from, to))
  }, [])

  const closeFilesUnder = useCallback((
    identity: WorktreeTabIdentity,
    paths: string[],
  ): { activeClosed: boolean; nextSelectionKey: string | null } => {
    const result = closeFilePathsInState(state, identity, paths)
    setState(result.state)
    return { activeClosed: result.activeClosed, nextSelectionKey: result.nextSelectionKey }
  }, [state])

  const activateTab = useCallback((worktreeKey: string, tabKey: string): string | null => {
    const result = activateTabInState(state, worktreeKey, tabKey)
    if (!result) return null
    setState(result.state)
    return result.selectedKey
  }, [state])

  const reorderTab = useCallback((
    worktreeKey: string,
    tabKey: string,
    toIndex: number,
  ): void => {
    setState((current) => reorderTabInState(current, worktreeKey, tabKey, toIndex))
  }, [])

  const closeTab = useCallback((
    worktreeKey: string,
    tabKey: string,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeTabInState(state, worktreeKey, tabKey)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const closeTabs = useCallback((
    worktreeKey: string,
    tabKeys: string[],
    activeTabKey?: string | null,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeTabsInState(state, worktreeKey, tabKeys, { activeTabKey })
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const setTabState = useCallback((
    worktreeKey: string,
    tabKey: string,
    nextState: SessionState,
  ): void => {
    setState((current) => setTabStateInState(current, worktreeKey, tabKey, nextState))
  }, [])

  const syncSession = useCallback((selection: SessionSelection): void => {
    setState((current) => syncTabFromSession(current, selection))
  }, [])

  const applySessionSnapshot = useCallback((
    identity: SessionTabIdentity,
    session: Session,
    options: { bumpAttach?: boolean; ensureOpen?: boolean } = {},
  ): void => {
    setState((current) => applySessionSnapshotInState(current, identity, session, options))
  }, [])

  const closeSessionByIdentity = useCallback((
    identity: SessionTabIdentity,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeSessionTabByIdentityInState(state, identity)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const relaunchSession = useCallback((selection: SessionSelection): string => {
    setState((current) => relaunchSessionTab(current, selection, {
      bumpAttach: selection.session.state === 'live',
    }))
    return sessionKey(
      selection.host.id,
      selection.repo.id,
      selection.worktree.id,
      selection.session.id,
    )
  }, [])

  const removeSession = useCallback((
    selection: SessionSelection,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeSessionTabInState(state, selection)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const removeWorktree = useCallback((
    hostId: string,
    repoId: string,
    worktreeId: string,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeWorktreeTabsInState(state, hostId, repoId, worktreeId)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const removeRepo = useCallback((
    hostId: string,
    repoId: string,
  ): Omit<CloseTabResult, 'state'> => {
    const result = closeRepoTabsInState(state, hostId, repoId)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const removeHost = useCallback((hostId: string): Omit<CloseTabResult, 'state'> => {
    const result = closeHostTabsInState(state, hostId)
    setState(result.state)
    return {
      activeClosed: result.activeClosed,
      nextSelectionKey: result.nextSelectionKey,
    }
  }, [state])

  const restoreFileTabs = useCallback((snapshot: RestorableFileTabs): void => {
    setState((current) => restoreFileTabsInState(current, snapshot))
  }, [])

  return {
    state,
    handleTreeSelection,
    activateWorktree: activateWorktreeByIdentity,
    openFile,
    openDiff,
    openReview,
    pinTab,
    renameFile,
    closeFilesUnder,
    activateTab,
    reorderTab,
    closeTab,
    closeTabs,
    setTabState,
    syncSession,
    applySessionSnapshot,
    closeSessionByIdentity,
    relaunchSession,
    removeSession,
    removeWorktree,
    removeRepo,
    removeHost,
    restoreFileTabs,
  }
}
