import { useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { Alert } from '../../components/Alert'
import { Button } from '../../components/Button'
import { Field } from '../../components/Field'
import { ApiError } from '../../lib/api'

export function AccountScreen() {
  const { state, changePassword, logout } = useAuth()
  const user = state.phase === 'ready' ? state.user : null
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setMessage(null)
    if (newPassword.length < 12) {
      setError('Password must be at least 12 characters.')
      return
    }
    if (newPassword !== confirm) {
      setError('Passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setConfirm('')
      setMessage('Password updated.')
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Password change failed.')
    } finally {
      setBusy(false)
    }
  }

  if (!user) {
    return null
  }

  return (
    <section className="mx-auto max-w-2xl space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
        <p className="text-sm text-muted">Your identity on this iCode instance.</p>
      </header>

      <div className="rounded-lg border border-line bg-panel p-5">
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">Name</dt>
            <dd className="mt-1 text-sm text-ink">{user.name}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">Username</dt>
            <dd className="mt-1 text-sm text-ink">{user.username}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">Role</dt>
            <dd className="mt-1 text-sm capitalize text-ink">{user.role}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">Status</dt>
            <dd className="mt-1 text-sm capitalize text-ink">{user.status}</dd>
          </div>
        </dl>
      </div>

      <form className="space-y-4 rounded-lg border border-line bg-panel p-5" onSubmit={onSubmit}>
        <div>
          <h2 className="text-lg font-medium">Change password</h2>
          <p className="mt-1 text-sm text-muted">Changing your password signs out other sessions.</p>
        </div>
        <Field
          label="Current password"
          type="password"
          name="currentPassword"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
        <Field
          label="New password"
          type="password"
          name="newPassword"
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          hint="At least 12 characters."
        />
        <Field
          label="Confirm new password"
          type="password"
          name="confirm"
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {error ? <Alert tone="error">{error}</Alert> : null}
        {message ? <Alert tone="success">{message}</Alert> : null}
        <div className="flex justify-between gap-3">
          <Button variant="secondary" onClick={() => void logout()}>
            Sign out
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Update password'}
          </Button>
        </div>
      </form>
    </section>
  )
}
