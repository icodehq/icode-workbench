import { useState } from 'react'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert, Button, Form, Input } from '../components/ui'
import { useAuth } from '../state/AuthProvider'
import { ApiError } from '@shared/client/api/client'
import { useT } from '../i18n'

interface PasswordValues {
  currentPassword: string
  newPassword: string
  confirm: string
}

export function ForcePasswordPage() {
  const t = useT()
  const { changePassword, logout } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onFinish(values: PasswordValues) {
    setError(null)
    setBusy(true)
    try {
      await changePassword(values.currentPassword, values.newPassword)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Password change failed.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title={t('Choose a new password')}
      subtitle={t('Your administrator created a temporary password. Replace it before continuing.')}
    >
      <Form<PasswordValues> layout="vertical" requiredMark={false} onFinish={onFinish}>
        <Form.Item
          name="currentPassword"
          label={t('Current password')}
          rules={[{ required: true, message: t('Enter your current password.') }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="newPassword"
          label={t('New password')}
          rules={[
            { required: true, message: t('Enter a new password.') },
            { min: 12, message: t('Password must be at least 12 characters.') },
          ]}
          extra={t('At least 12 characters.')}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label={t('Confirm new password')}
          rules={[
            { required: true, message: t('Confirm the new password.') },
            {
              validator: (value, values) =>
                value === values.newPassword ? undefined : t('Passwords do not match.'),
            },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <div className="flex gap-3">
          <Button htmlType="button" onClick={() => void logout()}>
            {t('Sign out')}
          </Button>
          <Button type="primary" htmlType="submit" className="flex-1" loading={busy}>
            {busy ? t('Saving…') : t('Set password')}
          </Button>
        </div>
      </Form>
    </AuthLayout>
  )
}
