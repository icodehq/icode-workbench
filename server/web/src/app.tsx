import { useAuth } from './auth/AuthProvider'
import { Alert } from './components/Alert'
import { Button } from './components/Button'
import { AppShell } from './screens/AppShell'
import { ForcePasswordScreen } from './screens/ForcePasswordScreen'
import { LoginScreen } from './screens/LoginScreen'
import { SetupScreen } from './screens/SetupScreen'

export function App() {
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
          <Alert tone="error">{bootError}</Alert>
          <Button onClick={() => void refresh()}>Retry</Button>
        </div>
      </main>
    )
  }
  if (state.phase === 'setup') {
    return <SetupScreen />
  }
  if (state.phase === 'anonymous') {
    return <LoginScreen />
  }
  if (state.phase === 'mustChange') {
    return <ForcePasswordScreen />
  }
  return <AppShell />
}
