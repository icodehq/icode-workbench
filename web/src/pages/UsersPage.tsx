import { useEffect, useState } from 'react'
import { useAuth } from '../state/AuthProvider'
import type { Role, User, UserStatus } from '@shared/client/types/user'
import { Alert, Button, Form, Input } from '../components/ui'
import { ApiError } from '@shared/client/api/client'
import { useT } from '../i18n'
import { createUser, listUsers, resetPassword, updateUser } from '@shared/client/api/users'

interface CreateValues {
  name: string
  username: string
  password: string
  role: Role
}

interface ResetValues {
  password: string
}

export function UsersPage() {
  const t = useT()
  const { state } = useAuth()
  const currentUser = state.phase === 'ready' ? state.user : null
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [createForm] = Form.useForm<CreateValues>()
  const [resetFor, setResetFor] = useState<User | null>(null)
  const [resetForm] = Form.useForm<ResetValues>()
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const result = await listUsers()
      setUsers(result.users)
      setError(null)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Unable to load users.'))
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

  async function onCreate(values: CreateValues) {
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const user = await createUser({
        name: values.name.trim(),
        username: values.username.trim(),
        password: values.password,
        role: values.role,
      })
      setUsers((current) => [...current, user])
      createForm.resetFields()
      setShowCreate(false)
      setMessage(`Created ${user.username}. Share the temporary password securely.`)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Unable to create user.'))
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
      setError(cause instanceof ApiError ? cause.message : t('Unable to update user.'))
    }
  }

  async function onRename(user: User) {
    const value = window.prompt(t('Display name'), user.name)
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
      setError(cause instanceof ApiError ? cause.message : t('Unable to rename user.'))
    }
  }

  async function onReset(values: ResetValues) {
    if (!resetFor) {
      return
    }
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const user = await resetPassword(resetFor.id, values.password)
      applyUser(user)
      setResetFor(null)
      resetForm.resetFields()
      setMessage(`Reset the password for ${user.username}.`)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Unable to reset password.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="max-w-5xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-muted">{t('All users share this instance\'s hosts and repositories.')}</p>
        <Button onClick={() => setShowCreate((value) => !value)}>
          {showCreate ? t('Cancel') : t('Add user')}
        </Button>
      </header>

      {showCreate ? (
        <Form<CreateValues>
          form={createForm}
          layout="vertical"
          requiredMark={false}
          initialValues={{ role: 'member' }}
          className="rounded-lg border border-line bg-panel p-5"
          onFinish={onCreate}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Form.Item
              name="name"
              label={t('Name')}
              rules={[{ required: true, message: t('Enter a name.') }]}
            >
              <Input autoComplete="name" />
            </Form.Item>
            <Form.Item
              name="username"
              label={t('Username')}
              rules={[
                { required: true, message: t('Enter a username.') },
                {
                  pattern: /^[a-z0-9][a-z0-9._-]{2,31}$/i,
                  message: t('Use 3-32 letters, digits, dots, underscores, or dashes.'),
                },
              ]}
              extra="3-32 characters: letters, digits, dots, underscores, or dashes."
            >
              <Input autoComplete="off" spellCheck={false} />
            </Form.Item>
            <Form.Item
              name="password"
              label={t('Temporary password')}
              rules={[
                { required: true, message: t('Enter a temporary password.') },
                { min: 12, message: t('Temporary password must be at least 12 characters.') },
              ]}
              extra="At least 12 characters; changed on first login."
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="role" label={t('Role')}>
              <select className="h-11 w-full rounded-md border border-line bg-canvas px-2.5 text-[16px] text-ink outline-none transition-[border-color,box-shadow] duration-150 focus:border-accent focus:ring-2 focus:ring-accent/25 sm:h-[38px] sm:text-[12px]">
                <option value="member">{t('Member')}</option>
                <option value="admin">{t('Admin')}</option>
              </select>
            </Form.Item>
          </div>
          <div>
            <Button type="primary" htmlType="submit" loading={busy}>
              {busy ? t('Creating…') : t('Create user')}
            </Button>
          </div>
        </Form>
      ) : null}

      {resetFor ? (
        <Form<ResetValues>
          form={resetForm}
          layout="vertical"
          requiredMark={false}
          className="rounded-lg border border-line bg-panel p-5"
          onFinish={onReset}
        >
          <div className="flex flex-wrap items-end gap-3">
            <Form.Item
              name="password"
              label={`New temporary password for ${resetFor.username}`}
              className="min-w-64 flex-1"
              rules={[
                { required: true, message: t('Enter a temporary password.') },
                { min: 12, message: t('Temporary password must be at least 12 characters.') },
              ]}
              extra="At least 12 characters; the user must change it on next login."
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={busy}>{t('Reset password')}</Button>
            <Button htmlType="button" onClick={() => { setResetFor(null); resetForm.resetFields() }}>
              Cancel
            </Button>
          </div>
        </Form>
      ) : null}

      {error ? <Alert type="error" showIcon message={error} /> : null}
      {message ? <Alert type="success" showIcon message={message} /> : null}

      <div className="overflow-x-auto rounded-lg border border-line bg-panel">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-3 font-medium">{t('User')}</th>
              <th className="px-4 py-3 font-medium">{t('Role')}</th>
              <th className="px-4 py-3 font-medium">{t('Status')}</th>
              <th className="px-4 py-3 font-medium">{t('Last login')}</th>
              <th className="px-4 py-3 font-medium text-right">{t('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td className="px-4 py-6 text-muted" colSpan={5}>{t('Loading…')}</td></tr>
            ) : users.length === 0 ? (
              <tr><td className="px-4 py-6 text-muted" colSpan={5}>{t('No users yet.')}</td></tr>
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
                    value={user.role === 'admin' ? t('Admin') : t('Member')}
                    disabled={user.id === currentUser?.id}
                    onChange={(event) => void onPatch(user, { role: event.target.value as Role })}
                  >
                    <option value="member">{t('Member')}</option>
                    <option value="admin">{t('Admin')}</option>
                  </select>
                </td>
                <td className="px-4 py-3">
                  <select
                    className="h-9 rounded-md border border-line bg-panel px-2 text-sm text-ink"
                    value={user.status === 'active' ? t('Active') : t('Disabled')}
                    disabled={user.id === currentUser?.id}
                    onChange={(event) => void onPatch(user, { status: event.target.value as UserStatus })}
                  >
                    <option value="active">{t('Active')}</option>
                    <option value="disabled">{t('Disabled')}</option>
                  </select>
                </td>
                <td className="px-4 py-3 text-muted">
                  {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : 'Never'}
                </td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-2">
                    <Button type="text" size="small" onClick={() => void onRename(user)}>
                      Rename
                    </Button>
                    {user.id !== currentUser?.id ? (
                      <Button
                        type="text"
                        size="small"
                        onClick={() => { setResetFor(user) }}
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
