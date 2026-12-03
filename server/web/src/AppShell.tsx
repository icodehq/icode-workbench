import { useState } from 'react'
import { useAuth } from './state/AuthProvider'
import { Badge, Button, Tabs } from './components/ui'
import { Brand } from './components/Brand'
import { HostTree } from './components/workbench/HostTree'
import { Detail } from './components/workbench/Detail'
import { RepoDetail } from './components/workbench/RepoDetail'
import { WorktreeDetail } from './components/workbench/WorktreeDetail'
import { SessionDetail } from './components/workbench/SessionDetail'
import { selectionKey, type WorkbenchSelection } from './components/workbench/tree-model'
import { ServerIcon } from './components/workbench/icons'
import { AccountPage } from './pages/AccountPage'
import { UsersPage } from './pages/UsersPage'

type AppView = 'sessions' | 'settings'
type SettingsView = 'account' | 'users'

export function AppShell() {
  const { state, logout } = useAuth()
  const [view, setView] = useState<AppView>('sessions')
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

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] bg-canvas text-ink md:h-screen md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-1 md:overflow-hidden">
      <aside className="workbench-sidebar flex max-h-[50dvh] flex-col border-b border-line bg-panel md:h-screen md:max-h-none md:border-b-0 md:border-r">
        <div className="border-b border-line px-4 py-4">
          <Brand />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <HostTree selectedKey={selectedKey} onSelect={setSelection} />
        </div>

        <div className="space-y-3 border-t border-line p-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-ink">{user.name}</p>
            <p className="truncate text-xs text-muted">{user.username}</p>
          </div>
          <Button block onClick={() => void logout()}>
            Sign out
          </Button>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-col md:h-screen">
        <Tabs
          items={[
            { key: 'sessions', label: 'Sessions' },
            { key: 'settings', label: 'Settings' },
          ]}
          activeKey={view}
          onChange={(key) => setView(key as AppView)}
          ariaLabel="Open views"
          className="shrink-0 px-3"
        />

        {view === 'sessions' ? (
          <WorkbenchPanel selection={selection} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <Tabs
              items={settingsItems}
              activeKey={settingsView}
              onChange={(key) => setSettingsView(key as SettingsView)}
              ariaLabel="Settings views"
              className="shrink-0 px-3"
            />
            <div className="min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
              {settingsView === 'users' && user.role === 'admin' ? <UsersPage /> : <AccountPage />}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

function WorkbenchPanel({ selection }: { selection: WorkbenchSelection | null }) {
  if (!selection) {
    return (
      <section className="auth-enter flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="max-w-sm space-y-3 text-center">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
            <ServerIcon />
          </span>
          <h1 className="text-balance text-lg font-semibold tracking-tight">Select a host, repository, worktree, or session</h1>
          <p className="text-pretty text-[11px] leading-relaxed text-muted">
            Expand a host to see its repositories, worktrees, and sessions.
          </p>
        </div>
      </section>
    )
  }

  if (selection.kind === 'repo') {
    return <RepoDetail key={selectionKey(selection)} host={selection.host} repo={selection.repo} />
  }

  if (selection.kind === 'worktree') {
    return (
      <WorktreeDetail
        key={selectionKey(selection)}
        host={selection.host}
        repo={selection.repo}
        worktree={selection.worktree}
      />
    )
  }

  if (selection.kind === 'session') {
    return (
      <SessionDetail
        key={selectionKey(selection)}
        host={selection.host}
        repo={selection.repo}
        worktree={selection.worktree}
        session={selection.session}
      />
    )
  }

  const host = selection.host
  return (
    <section
      key={selectionKey(selection)}
      className="auth-enter min-h-0 flex-1 overflow-y-auto p-6 md:p-10"
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">{host.name}</h1>
          <Badge status={host.online ? 'success' : 'default'} text={host.online ? 'Online' : 'Offline'} />
        </div>
      </header>
      <dl className="workbench-panel mt-8 grid max-w-2xl gap-4 rounded-lg border border-line bg-panel p-5 sm:grid-cols-2">
        <Detail label="Platform" value={host.platform || 'Unknown'} />
        <Detail label="Architecture" value={host.arch || 'Unknown'} />
        <Detail label="Agent version" value={host.version || 'Unknown'} />
        <Detail label="Last seen" value={host.lastSeenAt ? new Date(host.lastSeenAt).toLocaleString() : 'Never'} />
      </dl>
    </section>
  )
}
