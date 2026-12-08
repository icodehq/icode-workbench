import { request } from './client'
import type { Role, User, UserStatus } from '../types/user'

export function listUsers(): Promise<{ users: User[] }> {
  return request<{ users: User[] }>('/v1/users')
}

export function createUser(input: {
  name: string
  username: string
  password: string
  role: Role
}): Promise<User> {
  return request<{ user: User }>('/v1/users', { method: 'POST', body: input }).then((result) => result.user)
}

export function updateUser(
  id: string,
  patch: { name?: string; role?: Role; status?: UserStatus },
): Promise<User> {
  return request<{ user: User }>(`/v1/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  }).then((result) => result.user)
}

export function resetPassword(id: string, password: string): Promise<User> {
  return request<{ user: User }>(`/v1/users/${encodeURIComponent(id)}/reset-password`, {
    method: 'POST',
    body: { password },
  }).then((result) => result.user)
}
