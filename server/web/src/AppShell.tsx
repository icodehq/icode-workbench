import { useState } from 'react'
import { useAuth } from './state/AuthProvider'
import { Button, Tabs } from './components/ui'
import { Brand } from './components/Brand'
import { HostTree } from './components/workbench/HostTree'
import {
  hostKey,
  repoKey,
  selectionKey,
  sessionKey,
  worktreeKey,
  type SessionActionKind,
  type SessionSelection,
} from './components/workbench/tree-model'
import type { Host } from './types/host'
import type { Repo } from './types/repo'
import type { Worktree } from './types/worktree'
import { WorkspaceSurface } from './components/workbench/WorkspaceSurface'
import { activeTab } from './components/workbench/workspace-tabs'
import { useWorkspaceTabs } from './components/workbench/use-workspace-tabs'
import { AccountPage } from './pages/AccountPage'
import { ProvidersPage } from './pages/ProvidersPage'
import { UsersPage } from './pages/UsersPage'

type AppView = 'workbench' | 'settings'
type SettingsView = 'account' | 'providers' | 'users'

export function AppShell() {
  const { state, logout } = useAuth()
  const [view, setView] = useState<AppView>('workbench')
  const [settingsView, setSettingsView] = useState<SettingsView>('account')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const workspace = useWorkspaceTabs()

  if (state.phase !== 'ready') {
    return null
  }
  const user = state.user
  const isAdmin = user.role === 'admin'
  const settingsItems = [
    { key: 'account', label: 'Account' },
    ...(isAdmin ? [{ key: 'providers', label: 'Providers' }] : []),
    ...(isAdmin ? [{ key: 'users', label: 'Users' }] : []),
  ]
  const settingsOpen = view === 'settings'
  const activeSessionId = settingsOpen
    ? null
    : activeTab(workspace.state)?.sessionId ?? null

  function closeTab(worktreeKey: string, tabKey: string): void {
    const result = workspace.closeTab(worktreeKey, tabKey)
    if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
  }

  function activateTab(worktreeKey: string, tabKey: string): void {
    const next = workspace.activateTab(worktreeKey, tabKey)
    if (next !== null) setSelectedKey(next)
  }

  function handleSessionAction(
    action: SessionActionKind | 'rename',
    selection: SessionSelection,
  ): void {
    if (action === 'rename') {
      workspace.syncSession(selection)
      return
    }
    if (action === 'remove') {
      const result = workspace.removeSession(selection)
      const removedKey = sessionKey(
        selection.host.id,
        selection.repo.id,
        selection.worktree.id,
        selection.session.id,
      )
      if (selectedKey === removedKey) {
        setSelectedKey(
          result.nextSelectionKey
            ?? worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id),
        )
      } else if (result.activeClosed && result.nextSelectionKey !== null) {
        setSelectedKey(result.nextSelectionKey)
      }
      return
    }
    if (action === 'resume' || action === 'restart') {
      const nextKey = workspace.relaunchSession(selection)
      setSelectedKey(nextKey)
      setView('workbench')
      return
    }
    workspace.syncSession(selection)
  }

  function handleRepositoryRemoved(host: Host, repo: Repo): void {
    const result = workspace.removeRepo(host.id, repo.id)
    const repoPrefix = `repo:${host.id}:${repo.id}`
    const worktreePrefix = `worktree:${host.id}:${repo.id}:`
    const sessionPrefix = `session:${host.id}:${repo.id}:`
    const selectedInRepo = selectedKey === repoPrefix
      || (selectedKey?.startsWith(worktreePrefix) ?? false)
      || (selectedKey?.startsWith(sessionPrefix) ?? false)
    if (result.activeClosed || selectedInRepo) {
      setSelectedKey(result.nextSelectionKey ?? hostKey(host.id))
    }
  }

  function handleWorktreeRemoved(host: Host, repo: Repo, worktree: Worktree): void {
    const result = workspace.removeWorktree(host.id, repo.id, worktree.id)
    const worktreeKeyValue = worktreeKey(host.id, repo.id, worktree.id)
    const selectedInWorktree = selectedKey === worktreeKeyValue
      || (selectedKey?.startsWith(`session:${host.id}:${repo.id}:${worktree.id}:`) ?? false)
    if (result.activeClosed || selectedInWorktree) {
      setSelectedKey(result.nextSelectionKey ?? repoKey(host.id, repo.id))
    }
  }

  function handleHostRevoked(host: Host): void {
    const result = workspace.removeHost(host.id)
    const selectedInHost = selectedKey === `host:${host.id}`
      || (selectedKey?.startsWith(`repo:${host.id}:`) ?? false)
      || (selectedKey?.startsWith(`worktree:${host.id}:`) ?? false)
      || (selectedKey?.startsWith(`session:${host.id}:`) ?? false)
    if (result.activeClosed || selectedInHost) setSelectedKey(null)
  }

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] bg-canvas text-ink md:h-screen md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-1 md:overflow-hidden">
      <aside className="workbench-sidebar flex max-h-[50dvh] flex-col border-b border-line bg-panel md:h-screen md:max-h-none md:border-b-0 md:border-r">
        <div className="border-b border-line px-4 py-4">
          <Brand />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <HostTree
            selectedKey={selectedKey}
            activeSessionId={activeSessionId}
            isAdmin={isAdmin}
            onSessionAction={handleSessionAction}
            onWorktreeRemoved={handleWorktreeRemoved}
            onRepositoryRemoved={handleRepositoryRemoved}
            onHostRevoked={handleHostRevoked}
            onSelect={(next) => {
              if (next === null) {
                setSelectedKey(null)
                return
              }
              setSelectedKey(selectionKey(next))
              setView('workbench')
              workspace.handleTreeSelection(next)
            }}
          />
        </div>

        <div className="space-y-2 border-t border-line p-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-ink">{user.name}</p>
            <p className="truncate text-xs text-muted">{user.username}</p>
          </div>
          <Button
            block
            type="text"
            onClick={() => setView(settingsOpen ? 'workbench' : 'settings')}
          >
            <span className="w-full text-left">{settingsOpen ? 'Back to workbench' : 'Settings'}</span>
          </Button>
          <Button block type="text" onClick={() => void logout()}>
            <span className="w-full text-left">Sign out</span>
          </Button>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-col md:h-screen">
        <div className={settingsOpen ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
          <WorkspaceSurface
            state={workspace.state}
            visible={!settingsOpen}
            onActivateTab={activateTab}
            onCloseTab={closeTab}
            onTabState={workspace.setTabState}
          />
        </div>
        {settingsOpen ? (
          <div className="auth-enter flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-6 pb-3 pt-6 md:px-10 md:pt-8">
              <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
            </div>
            <Tabs
              items={settingsItems}
              activeKey={settingsView}
              onChange={(key) => setSettingsView(key as SettingsView)}
              ariaLabel="Settings views"
              className="shrink-0 px-3 md:px-7"
            />
            <div className="min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
              {settingsView === 'users' && isAdmin
                ? <UsersPage />
                : settingsView === 'providers' && isAdmin
                  ? <ProvidersPage />
                  : <AccountPage />}
            </div>
          </div>
        ) : null}
      </main>
    </div>
  )
}
