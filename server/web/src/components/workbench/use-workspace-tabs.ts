import { useCallback, useState } from 'react'
import type { SessionState } from '../../types/session'
import type { WorkbenchSelection } from './tree-model'
import {
  activateTab as activateTabInState,
  activateWorktree as activateWorktreeInState,
  centerActionForSelection,
  closeTab as closeTabInState,
  createWorkspaceTabsState,
  openSessionTab,
  setTabState as setTabStateInState,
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

  return {
    state,
    handleTreeSelection,
    activateTab,
    closeTab,
    setTabState,
  }
}
