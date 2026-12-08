import { describe, expect, it } from 'vitest'
import { authReducer, initialAuthState } from './auth-state'
import type { User } from '@shared/client/types/auth'

const user: User = {
  id: 'usr_1', name: 'Admin', username: 'admin', role: 'admin',
  status: 'active', mustChangePassword: false,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  lastLoginAt: null,
}

describe('authReducer', () => {
  it('starts booting', () => {
    expect(initialAuthState).toEqual({ phase: 'booting' })
  })

  it('routes setup-required boot to setup', () => {
    expect(authReducer(initialAuthState, {
      type: 'booted', status: { setupRequired: true, authenticated: false },
    })).toEqual({ phase: 'setup' })
  })

  it('routes an authenticated session to ready', () => {
    expect(authReducer(initialAuthState, {
      type: 'booted',
      status: { setupRequired: false, authenticated: true, user },
    })).toEqual({ phase: 'ready', user })
  })

  it('routes a forced-change session to mustChange', () => {
    expect(authReducer(initialAuthState, {
      type: 'booted',
      status: { setupRequired: false, authenticated: true, user, mustChangePassword: true },
    })).toEqual({ phase: 'mustChange', user })
  })

  it('routes an unauthenticated boot to anonymous', () => {
    expect(authReducer(initialAuthState, {
      type: 'booted', status: { setupRequired: false, authenticated: false },
    })).toEqual({ phase: 'anonymous' })
  })

  it('moves to ready after password change', () => {
    expect(authReducer({ phase: 'mustChange', user }, {
      type: 'passwordChanged', user: { ...user, mustChangePassword: false },
    })).toEqual({ phase: 'ready', user: { ...user, mustChangePassword: false } })
  })

  it('clears the session on logout', () => {
    expect(authReducer({ phase: 'ready', user }, { type: 'loggedOut' }))
      .toEqual({ phase: 'anonymous' })
  })
})
