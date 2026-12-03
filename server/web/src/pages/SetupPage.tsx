import { useState } from 'react'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert, Button, Form, Input } from '../components/ui'
import { useAuth } from '../state/AuthProvider'
import { ApiError } from '../api/client'

interface SetupValues {
  adminToken: string
  name: string
  username: string
  password: string
  confirm: string
}

export function SetupPage() {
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
      setError(cause instanceof ApiError ? cause.message : 'Setup failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title="Set up iCode" subtitle="Create the first administrator for this instance.">
      <Form<SetupValues> layout="vertical" requiredMark={false} onFinish={onFinish}>
        <Form.Item
          name="adminToken"
          label="Admin token"
          rules={[{ required: true, message: 'Enter the admin token.' }]}
          extra="Located in admin.token in the icode-api data directory."
        >
          <Input.Password autoComplete="off" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="name"
          label="Name"
          rules={[{ required: true, message: 'Enter a name.' }]}
        >
          <Input autoComplete="name" />
        </Form.Item>
        <Form.Item
          name="username"
          label="Username"
          rules={[
            { required: true, message: 'Enter a username.' },
            {
              pattern: /^[a-z0-9][a-z0-9._-]{2,31}$/i,
              message: 'Use 3-32 letters, digits, dots, underscores, or dashes.',
            },
          ]}
          extra="3-32 characters: letters, digits, dots, underscores, or dashes."
        >
          <Input autoComplete="username" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="password"
          label="Password"
          rules={[
            { required: true, message: 'Enter a password.' },
            { min: 12, message: 'Password must be at least 12 characters.' },
          ]}
          extra="At least 12 characters."
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="Confirm password"
          rules={[
            { required: true, message: 'Confirm the password.' },
            {
              validator: (value, values) =>
                value === values.password ? undefined : 'Passwords do not match.',
            },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <Button type="primary" htmlType="submit" block loading={busy}>
          {busy ? 'Setting up…' : 'Create administrator'}
        </Button>
      </Form>
    </AuthLayout>
  )
}
