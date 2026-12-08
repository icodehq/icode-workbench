import { useState } from 'react'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert, Button, Form, Input } from '../components/ui'
import { useAuth } from '../state/AuthProvider'
import { ApiError } from '@shared/client/api/client'
import { useT } from '../i18n'

interface SetupValues {
  adminToken: string
  name: string
  username: string
  password: string
  confirm: string
}

export function SetupPage() {
  const t = useT()
  const { setup } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onFinish(values: SetupValues) {
    setError(null)
    setBusy(true)
    try {
      await setup({
        adminToken: values.adminToken.trim(),
        name: values.name.trim(),
        username: values.username.trim(),
        password: values.password,
      })
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Setup failed.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('Set up iCode')} subtitle={t('Create the first administrator for this instance.')}>
      <Form<SetupValues> layout="vertical" requiredMark={false} onFinish={onFinish}>
        <Form.Item
          name="adminToken"
          label={t('Admin token')}
          rules={[{ required: true, message: t('Enter the admin token.') }]}
          extra={t('Located in admin.token in the icode-api data directory.')}
        >
          <Input.Password autoComplete="off" spellCheck={false} />
        </Form.Item>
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
          extra={t('3-32 characters: letters, digits, dots, underscores, or dashes.')}
        >
          <Input autoComplete="username" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="password"
          label={t('Password')}
          rules={[
            { required: true, message: t('Enter a password.') },
            { min: 12, message: t('Password must be at least 12 characters.') },
          ]}
          extra={t('At least 12 characters.')}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label={t('Confirm password')}
          rules={[
            { required: true, message: t('Confirm the password.') },
            {
              validator: (value, values) =>
                value === values.password ? undefined : t('Passwords do not match.'),
            },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <Button type="primary" htmlType="submit" block loading={busy}>
          {busy ? t('Setting up…') : t('Create administrator')}
        </Button>
      </Form>
    </AuthLayout>
  )
}
