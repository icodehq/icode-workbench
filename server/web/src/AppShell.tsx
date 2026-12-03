import { useState } from 'react'
import { useAuth } from './state/AuthProvider'
import { Button, Tabs } from './components/ui'
import { Brand } from './components/Brand'
import { HostTree } from './components/workbench/HostTree'
import { selectionKey, type WorkbenchSelection } from './components/workbench/tree-model'
import { SessionIcon } from './components/workbench/icons'
import { AccountPage } from './pages/AccountPage'
import { UsersPage } from './pages/UsersPage'

type AppView = 'workbench' | 'settings'
type SettingsView = 'account' | 'users'

export function AppShell() {
  const { state, logout } = useAuth()
  const [view, setView] = useState<AppView>('workbench')
  const [settingsView, setSettingsView] = useState<SettingsView>('account')
  const [selection, setSelection] = useState<WorkbenchSelection | null>(null)

  if (state.phase !== 'ready') {
    return null
  }
  const user = state.user
  const settingsItems = [
    { key: 'account', label: 'Account' },
    ...(user.role === 'admin' ? [{ key: 'users', label: 'Users' }] : []),
  ]
  const selectedKey = selection ? selectionKey(selection) : null
  const settingsOpen = view === 'settings'

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] bg-canvas text-ink md:h-screen md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-1 md:overflow-hidden">
      <aside className="workbench-sidebar flex max-h-[50dvh] flex-col border-b border-line bg-panel md:h-screen md:max-h-none md:border-b-0 md:border-r">
        <div className="border-b border-line px-4 py-4">
          <Brand />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <HostTree
            selectedKey={selectedKey}
            onSelect={(next) => {
              setSelection(next)
              setView('workbench')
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
              {settingsView === 'users' && user.role === 'admin' ? <UsersPage /> : <AccountPage />}
            </div>
          </div>
        ) : (
          <section className="auth-enter flex min-h-0 flex-1 items-center justify-center p-8">
            <div className="max-w-sm space-y-3 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-panel-raised text-muted">
                <SessionIcon className="h-[18px] w-[18px]" />
              </span>
              <h1 className="text-balance text-xl font-semibold tracking-tight">No workspace open</h1>
              <p className="text-pretty text-xs leading-relaxed text-muted">
                Session workspaces will open here.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
