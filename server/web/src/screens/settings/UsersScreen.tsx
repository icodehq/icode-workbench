import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import type { Role, User, UserStatus } from '../../auth/types'
import { Alert } from '../../components/Alert'
import { Button } from '../../components/Button'
import { Field } from '../../components/Field'
import { ApiError, createUser, listUsers, resetPassword, updateUser } from '../../lib/api'

export function UsersScreen() {
  const { state } = useAuth()
  const currentUser = state.phase === 'ready' ? state.user : null
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [resetFor, setResetFor] = useState<User | null>(null)
  const [resetValue, setResetValue] = useState('')
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const result = await listUsers()
      setUsers(result.users)
      setError(null)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to load users.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  function applyUser(updated: User) {
    setUsers((current) => current.map((user) => (user.id === updated.id ? updated : user)))
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setMessage(null)
    if (password.length < 12) {
      setError('Temporary password must be at least 12 characters.')
      return
    }
    setBusy(true)
    try {
      const user = await createUser({ name: name.trim(), username: username.trim(), password, role })
      setUsers((current) => [...current, user])
      setName('')
      setUsername('')
      setPassword('')
      setRole('member')
      setShowCreate(false)
      setMessage(`Created ${user.username}. Share the temporary password securely.`)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to create user.')
    } finally {
      setBusy(false)
    }
  }

  async function onPatch(user: User, patch: { role?: Role; status?: UserStatus }) {
    setError(null)
    setMessage(null)
    try {
      applyUser(await updateUser(user.id, patch))
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to update user.')
    }
  }

  async function onRename(user: User) {
    const value = window.prompt('Display name', user.name)
    if (value === null || !value.trim() || value.trim() === user.name) {
      return
    }
    await onPatchName(user, value.trim())
  }

  async function onPatchName(user: User, value: string) {
    setError(null)
    try {
      applyUser(await updateUser(user.id, { name: value }))
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to rename user.')
    }
  }

  async function onReset(event: FormEvent) {
    event.preventDefault()
    if (!resetFor) {
      return
    }
    setError(null)
    setMessage(null)
    if (resetValue.length < 12) {
      setError('Temporary password must be at least 12 characters.')
      return
    }
    setBusy(true)
    try {
      const user = await resetPassword(resetFor.id, resetValue)
      applyUser(user)
      setResetFor(null)
      setResetValue('')
      setMessage(`Reset the password for ${user.username}.`)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to reset password.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
          <p className="text-sm text-muted">All users share this instance&apos;s hosts and repositories.</p>
        </div>
        <Button onClick={() => setShowCreate((value) => !value)}>
          {showCreate ? 'Cancel' : 'Add user'}
        </Button>
      </header>

      {showCreate ? (
        <form className="grid gap-4 rounded-lg border border-line bg-panel p-5 sm:grid-cols-2" onSubmit={onCreate}>
          <Field label="Name" name="name" value={name} onChange={(event) => setName(event.target.value)} />
          <Field
            label="Username"
            name="username"
            autoComplete="off"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            hint="3-32 characters: letters, digits, dots, underscores, or dashes."
          />
          <Field
            label="Temporary password"
            type="password"
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            hint="At least 12 characters; changed on first login."
          />
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium">Role</span>
            <select
              className="h-10 w-full rounded-md border border-line bg-panel px-3 text-sm text-ink"
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={busy}>
              {busy ? 'Creating…' : 'Create user'}
            </Button>
          </div>
        </form>
      ) : null}

      {resetFor ? (
        <form className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-panel p-5" onSubmit={onReset}>
          <div className="min-w-64 flex-1">
            <Field
              label={`New temporary password for ${resetFor.username}`}
              type="password"
              name="resetPassword"
              autoComplete="new-password"
              value={resetValue}
              onChange={(event) => setResetValue(event.target.value)}
              hint="At least 12 characters; the user must change it on next login."
            />
          </div>
          <Button type="submit" disabled={busy}>Reset password</Button>
          <Button variant="secondary" onClick={() => { setResetFor(null); setResetValue('') }}>
            Cancel
          </Button>
        </form>
      ) : null}

      {error ? <Alert tone="error">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      <div className="overflow-x-auto rounded-lg border border-line bg-panel">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3 font-medium">User</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Last login</th>
              <th className="px-4 py-3 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td className="px-4 py-6 text-muted" colSpan={5}>Loading…</td></tr>
            ) : users.length === 0 ? (
              <tr><td className="px-4 py-6 text-muted" colSpan={5}>No users yet.</td></tr>
            ) : users.map((user) => (
              <tr key={user.id} className="border-b border-line/70 last:border-0">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{user.name}</p>
                      <p className="truncate text-xs text-muted">{user.username}</p>
                    </div>
                    {user.mustChangePassword ? (
                      <span className="rounded bg-panel-raised px-1.5 py-0.5 text-[11px] text-muted">temp password</span>
                    ) : null}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <select
                    className="h-9 rounded-md border border-line bg-panel px-2 text-sm text-ink"
                    value={user.role}
                    disabled={user.id === currentUser?.id}
                    onChange={(event) => void onPatch(user, { role: event.target.value as Role })}
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                </td>
                <td className="px-4 py-3">
                  <select
                    className="h-9 rounded-md border border-line bg-panel px-2 text-sm text-ink"
                    value={user.status}
                    disabled={user.id === currentUser?.id}
                    onChange={(event) => void onPatch(user, { status: event.target.value as UserStatus })}
                  >
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </td>
                <td className="px-4 py-3 text-muted">
                  {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : 'Never'}
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" className="h-8 px-2" onClick={() => void onRename(user)}>
                      Rename
                    </Button>
                    {user.id !== currentUser?.id ? (
                      <Button
                        variant="ghost"
                        className="h-8 px-2"
                        onClick={() => { setResetFor(user); setResetValue('') }}
                      >
                        Reset password
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
