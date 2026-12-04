import { useCallback, useState } from 'react'
import type { SessionState } from '../../types/session'
import {
  sessionKey,
  type SessionSelection,
  type WorkbenchSelection,
} from './tree-model'
import {
  activateTab as activateTabInState,
  activateWorktree as activateWorktreeInState,
  centerActionForSelection,
  closeHostTabs as closeHostTabsInState,
  closeRepoTabs as closeRepoTabsInState,
  closeSessionTab as closeSessionTabInState,
  closeTab as closeTabInState,
  closeWorktreeTabs as closeWorktreeTabsInState,
  createWorkspaceTabsState,
  openSessionTab,
  relaunchSessionTab,
  setTabState as setTabStateInState,
  syncTabFromSession,
  type CloseTabResult,
  type WorkspaceTabsState,
} from './workspace-tabs'

export interface WorkspaceTabsController {
  state: WorkspaceTabsState
  handleTreeSelection: (selection: WorkbenchSelection | null) => void
  activateTab: (worktreeKey: string, tabKey: string) => string | null
  closeTab: (
    worktreeKey: string,
    tabKey: string,
  ) => Omit<CloseTabResult, 'state'>
  setTabState: (
    worktreeKey: string,
    tabKey: string,
    nextState: SessionState,
  ) => void
  /** Update an open tab from a stopped/renamed session snapshot. */
  syncSession: (selection: SessionSelection) => void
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

  const activateTab = useCallback((worktreeKey: string, tabKey: string): string | null => {
    const result = activateTabInState(state, worktreeKey, tabKey)
    if (!result) return null
    setState(result.state)
    return result.selectedKey
  }, [state])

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

  return {
    state,
    handleTreeSelection,
    activateTab,
    closeTab,
    setTabState,
    syncSession,
    relaunchSession,
    removeSession,
    removeWorktree,
    removeRepo,
    removeHost,
  }
}
