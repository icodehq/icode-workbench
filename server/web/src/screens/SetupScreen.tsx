import { useState, type FormEvent } from 'react'
import { AuthLayout } from '../components/AuthLayout'
import { Alert } from '../components/Alert'
import { Button } from '../components/Button'
import { Field } from '../components/Field'
import { useAuth } from '../auth/AuthProvider'
import { ApiError } from '../lib/api'

export function SetupScreen() {
  const { setup } = useAuth()
  const [adminToken, setAdminToken] = useState('')
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (!adminToken.trim()) {
      setError('Enter the admin token from the icode-api data directory.')
      return
    }
    if (password.length < 12) {
      setError('Password must be at least 12 characters.')
      return
    }
    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await setup({ adminToken: adminToken.trim(), name: name.trim(), username: username.trim(), password })
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Setup failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title="Set up iCode" subtitle="Create the first administrator for this instance.">
      <form className="space-y-4" onSubmit={onSubmit}>
        <Field
          label="Admin token"
          type="password"
          name="adminToken"
          autoComplete="off"
          spellCheck={false}
          value={adminToken}
          onChange={(event) => setAdminToken(event.target.value)}
          hint="Located in admin.token in the icode-api data directory."
        />
        <Field
          label="Name"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Field
          label="Username"
          name="username"
          autoComplete="username"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          hint="3-32 characters: letters, digits, dots, underscores, or dashes."
        />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          hint="At least 12 characters."
        />
        <Field
          label="Confirm password"
          type="password"
          name="confirm"
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Setting up…' : 'Create administrator'}
        </Button>
      </form>
    </AuthLayout>
  )
}
