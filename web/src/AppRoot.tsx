import { Suspense, lazy } from 'react'
import { useAuth } from './state/AuthProvider'
import { Alert } from './components/ui'
import { Button } from './components/ui'
import { AppShell } from './AppShell'
import { ForcePasswordPage } from './pages/ForcePasswordPage'
import { LoginPage } from './pages/LoginPage'
import { SetupPage } from './pages/SetupPage'
import type { Shell } from './shell'

const MobileWorkbench = lazy(() =>
  import('./mobile/MobileWorkbench').then((module) => ({
    default: module.MobileWorkbench,
  })))

function MobileFallback() {
  return (
    <main className="flex h-dvh items-center justify-center bg-canvas">
      <p className="text-sm text-muted">Loading…</p>
    </main>
  )
}

export function App({ shell }: { shell: Shell }) {
  const { state, bootError, refresh } = useAuth()

  if (state.phase === 'booting') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-canvas">
        <p className="text-sm text-muted">Connecting to icode-api…</p>
      </main>
    )
  }
  if (bootError && state.phase === 'anonymous') {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-md space-y-4">
          <Alert type="error" showIcon message={bootError} />
          <Button onClick={() => void refresh()}>Retry</Button>
        </div>
      </main>
    )
  }
  if (state.phase === 'setup') {
    return <SetupPage />
  }
  if (state.phase === 'anonymous') {
    return <LoginPage />
  }
  if (state.phase === 'mustChange') {
    return <ForcePasswordPage />
  }
  if (shell === 'mobile') {
    return (
      <Suspense fallback={<MobileFallback />}>
        <MobileWorkbench />
      </Suspense>
    )
  }
  return <AppShell />
}
