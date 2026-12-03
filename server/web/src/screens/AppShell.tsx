import { useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { Button } from '../components/Button'
import { UsersScreen } from './settings/UsersScreen'
import { AccountScreen } from './settings/AccountScreen'

type SettingsView = 'users' | 'account'

export function AppShell() {
  const { state, logout } = useAuth()
  const [view, setView] = useState<SettingsView>(() => (
    typeof window !== 'undefined' && window.location.pathname === '/settings/users' ? 'users' : 'account'
  ))
  if (state.phase !== 'ready') {
    return null
  }
  const user = state.user

  return (
    <div className="grid min-h-screen grid-cols-1 bg-canvas text-ink md:grid-cols-[240px_1fr]">
      <aside className="flex flex-col border-b border-line bg-panel md:border-b-0 md:border-r">
        <div className="border-b border-line px-4 py-4">
          <p className="text-sm font-semibold tracking-tight">iCode</p>
          <p className="mt-1 text-xs text-muted">Shared workspace</p>
        </div>
        <nav className="flex-1 space-y-1 p-2">
          <p className="px-2 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wider text-muted">Settings</p>
          {user.role === 'admin' ? (
            <button
              type="button"
              className={`w-full rounded-md px-2 py-2 text-left text-sm ${view === 'users' ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'}`}
              onClick={() => setView('users')}
            >
              Users
            </button>
          ) : null}
          <button
            type="button"
            className={`w-full rounded-md px-2 py-2 text-left text-sm ${view === 'account' ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'}`}
            onClick={() => setView('account')}
          >
            Account
          </button>
        </nav>
        <div className="space-y-2 border-t border-line p-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-ink">{user.name}</p>
            <p className="truncate text-xs text-muted">{user.username}</p>
          </div>
          <Button variant="secondary" className="w-full" onClick={() => void logout()}>
            Sign out
          </Button>
        </div>
      </aside>
      <main className="min-w-0 p-6 md:p-10">
        {view === 'users' && user.role === 'admin' ? <UsersScreen /> : <AccountScreen />}
      </main>
    </div>
  )
}
