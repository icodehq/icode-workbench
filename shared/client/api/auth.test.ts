import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_EXPIRED_EVENT, ApiError } from './client'
import { getStatus, setupAdmin } from './auth'
import { updateUser } from './users'

const user = {
  id: 'usr_1', name: 'Admin', username: 'admin', role: 'admin' as const,
  status: 'active' as const, mustChangePassword: false,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  lastLoginAt: null,
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('api client', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    document.cookie = 'icode_csrf=csrf-token; path=/'
  })

  afterEach(() => {
    document.cookie = 'icode_csrf=; Max-Age=0; path=/'
    vi.unstubAllGlobals()
  })

  it('reads auth status same-origin', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      setupRequired: false, authenticated: true, user,
    }))
    const status = await getStatus()
    expect(status.authenticated).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith('/v1/auth/status', expect.objectContaining({
      credentials: 'same-origin',
    }))
  })

  it('sends the admin token only for setup', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { user }))
    await setupAdmin({
      adminToken: 'admin_test', name: 'Admin', username: 'admin',
      password: 'correct horse battery staple',
    })
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit
    const headers = options.headers as Headers
    expect(headers.get('Authorization')).toBe('Bearer admin_test')
    expect(headers.get('X-CSRF-Token')).toBeNull()
  })

  it('adds the CSRF header to unsafe requests', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { user }))
    await updateUser('usr_1', { role: 'member' })
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit
    const headers = options.headers as Headers
    expect(headers.get('X-CSRF-Token')).toBe('csrf-token')
    expect(options.method).toBe('PATCH')
  })

  it('maps the error envelope', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, {
      error: { code: 'last_admin', message: 'cannot remove the last active admin', requestId: 'req_1' },
    }))
    await expect(updateUser('usr_1', { role: 'member' })).rejects.toMatchObject({
      status: 409, code: 'last_admin', requestId: 'req_1',
    } satisfies Partial<ApiError>)
  })

  it('emits an auth-expired event on 401', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, {
      error: { code: 'unauthorized', message: 'authentication required' },
    }))
    let expired = false
    const listener = () => { expired = true }
    window.addEventListener(AUTH_EXPIRED_EVENT, listener)
    await expect(getStatus()).rejects.toBeInstanceOf(ApiError)
    window.removeEventListener(AUTH_EXPIRED_EVENT, listener)
    expect(expired).toBe(true)
  })
})
