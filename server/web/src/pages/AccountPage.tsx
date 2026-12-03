import { useState } from 'react'
import { useAuth } from '../state/AuthProvider'
import { Alert, Button, Form, Input } from '../components/ui'
import { ApiError } from '../api/client'

interface PasswordValues {
  currentPassword: string
  newPassword: string
  confirm: string
}

export function AccountPage() {
  const { state, changePassword, logout } = useAuth()
  const user = state.phase === 'ready' ? state.user : null
  const [form] = Form.useForm<PasswordValues>()
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onFinish(values: PasswordValues) {
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      await changePassword(values.currentPassword, values.newPassword)
      form.resetFields()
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

      <Form<PasswordValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        className="rounded-lg border border-line bg-panel p-5"
        onFinish={onFinish}
      >
        <div>
          <h2 className="text-lg font-medium">Change password</h2>
          <p className="mt-1 text-sm text-muted">Changing your password signs out other sessions.</p>
        </div>
        <Form.Item
          name="currentPassword"
          label="Current password"
          rules={[{ required: true, message: 'Enter your current password.' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="newPassword"
          label="New password"
          rules={[
            { required: true, message: 'Enter a new password.' },
            { min: 12, message: 'Password must be at least 12 characters.' },
          ]}
          extra="At least 12 characters."
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="Confirm new password"
          rules={[
            { required: true, message: 'Confirm the new password.' },
            {
              validator: (value, values) =>
                value === values.newPassword ? undefined : 'Passwords do not match.',
            },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        {message ? <Alert type="success" showIcon message={message} /> : null}
        <div className="flex justify-between gap-3">
          <Button htmlType="button" onClick={() => void logout()}>
            Sign out
          </Button>
          <Button type="primary" htmlType="submit" loading={busy}>
            {busy ? 'Saving…' : 'Update password'}
          </Button>
        </div>
      </Form>
    </section>
  )
}
