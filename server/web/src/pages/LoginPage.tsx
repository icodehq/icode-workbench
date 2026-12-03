import { useState } from 'react'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert, Button, Form, Input } from '../components/ui'
import { useAuth } from '../state/AuthProvider'
import { ApiError } from '../api/client'

interface LoginValues {
  username: string
  password: string
}

export function LoginPage() {
  const { login } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onFinish(values: LoginValues) {
    setError(null)
    setBusy(true)
    try {
      await login(values.username.trim(), values.password)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Login failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title="Sign in" subtitle="Use your iCode account.">
      <Form<LoginValues> layout="vertical" requiredMark={false} onFinish={onFinish}>
        <Form.Item
          name="username"
          label="Username"
          rules={[{ required: true, message: 'Enter your username.' }]}
        >
          <Input autoComplete="username" spellCheck={false} />
        </Form.Item>
        <Form.Item
          name="password"
          label="Password"
          rules={[{ required: true, message: 'Enter your password.' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <Button type="primary" htmlType="submit" block loading={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </Form>
    </AuthLayout>
  )
}
