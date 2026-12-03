import { useState } from 'react'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert, Button, Form, Input } from '../components/ui'
import { useAuth } from '../state/AuthProvider'
import { ApiError } from '../api/client'

interface PasswordValues {
  currentPassword: string
  newPassword: string
  confirm: string
}

export function ForcePasswordPage() {
  const { changePassword, logout } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onFinish(values: PasswordValues) {
    setError(null)
    setBusy(true)
    try {
      await changePassword(values.currentPassword, values.newPassword)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Password change failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title="Choose a new password"
      subtitle="Your administrator created a temporary password. Replace it before continuing."
    >
      <Form<PasswordValues> layout="vertical" requiredMark={false} onFinish={onFinish}>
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
        <div className="flex gap-3">
          <Button htmlType="button" onClick={() => void logout()}>
            Sign out
          </Button>
          <Button type="primary" htmlType="submit" className="flex-1" loading={busy}>
            {busy ? 'Saving…' : 'Set password'}
          </Button>
        </div>
      </Form>
    </AuthLayout>
  )
}
