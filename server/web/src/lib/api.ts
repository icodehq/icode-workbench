import type { AuthStatus, Role, User, UserStatus } from '../auth/types'
import { csrfToken } from './csrf'

export const AUTH_EXPIRED_EVENT = 'icode:auth-expired'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

interface RequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  skipAuthEvent?: boolean
  skipCSRF?: boolean
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers = new Headers(options.headers)
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (!options.skipCSRF && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) {
    const csrf = csrfToken()
    if (csrf) {
      headers.set('X-CSRF-Token', csrf)
    }
  }
  const response = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    const errorPayload = (payload as { error?: { code?: string; message?: string; requestId?: string } } | null)?.error
    const error = new ApiError(
      response.status,
      errorPayload?.code ?? 'request_failed',
      errorPayload?.message ?? response.statusText,
      errorPayload?.requestId,
    )
    if (response.status === 401 && errorPayload?.code === 'unauthorized' && !options.skipAuthEvent) {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
    }
    throw error
  }
  return payload as T
}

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
