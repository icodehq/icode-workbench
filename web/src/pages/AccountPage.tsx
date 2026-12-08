import { useState } from 'react'
import { useAuth } from '../state/AuthProvider'
import { Alert, Button, Form, Input } from '../components/ui'
import { ApiError } from '@shared/client/api/client'
import { useT } from '../i18n'

interface PasswordValues {
  currentPassword: string
  newPassword: string
  confirm: string
}

export function AccountPage() {
  const t = useT()
  const { state, changePassword } = useAuth()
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
      setMessage(t('Password updated.'))
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Password change failed.'))
    } finally {
      setBusy(false)
    }
  }

  if (!user) {
    return null
  }

  return (
    <section className="max-w-2xl space-y-8">
      <div className="rounded-lg border border-line bg-panel p-5">
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">{t('Name')}</dt>
            <dd className="mt-1 text-sm text-ink">{user.name}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">{t('Username')}</dt>
            <dd className="mt-1 text-sm text-ink">{user.username}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">{t('Role')}</dt>
            <dd className="mt-1 text-sm capitalize text-ink">{user.role === 'admin' ? t('Admin') : t('Member')}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-muted">{t('Status')}</dt>
            <dd className="mt-1 text-sm capitalize text-ink">{user.status === 'active' ? t('Active') : t('Disabled')}</dd>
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
          <h2 className="text-lg font-medium">{t('Change password')}</h2>
          <p className="mt-1 text-sm text-muted">{t('Changing your password signs out other sessions.')}</p>
        </div>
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
        {message ? <Alert type="success" showIcon message={message} /> : null}
        <div className="flex justify-end">
          <Button type="primary" htmlType="submit" loading={busy}>
            {busy ? t('Saving…') : t('Update password')}
          </Button>
        </div>
      </Form>
    </section>
  )
}
