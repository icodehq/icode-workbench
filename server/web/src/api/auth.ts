import { request } from './client'
import type { AuthStatus, User } from '../types/auth'

export function getStatus(): Promise<AuthStatus> {
  return request<AuthStatus>('/v1/auth/status')
}

export async function setupAdmin(input: {
  adminToken: string
  name: string
  username: string
  password: string
}): Promise<User> {
  const result = await request<{ user: User }>('/v1/auth/setup', {
    method: 'POST',
    headers: { Authorization: `Bearer ${input.adminToken}` },
    body: { name: input.name, username: input.username, password: input.password },
    skipAuthEvent: true,
    skipCSRF: true,
  })
  return result.user
}

export async function login(username: string, password: string): Promise<{ user: User; mustChangePassword: boolean }> {
  return request<{ user: User; mustChangePassword: boolean }>('/v1/auth/login', {
    method: 'POST',
    body: { username, password },
    skipAuthEvent: true,
    skipCSRF: true,
  })
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>('/v1/auth/logout', { method: 'POST', skipAuthEvent: true })
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<User> {
  const result = await request<{ user: User }>('/v1/auth/password', {
    method: 'PATCH',
    body: { currentPassword, newPassword },
  })
  return result.user
}
