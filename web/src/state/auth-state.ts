import type { AuthStatus, User } from '@shared/client/types/auth'

export type AuthState =
  | { phase: 'booting' }
  | { phase: 'setup' }
  | { phase: 'anonymous' }
  | { phase: 'mustChange'; user: User }
  | { phase: 'ready'; user: User }

export type AuthAction =
  | { type: 'booted'; status: AuthStatus }
  | { type: 'authenticated'; user: User; mustChangePassword: boolean }
  | { type: 'setupRequired' }
  | { type: 'loggedOut' }
  | { type: 'passwordChanged'; user: User }
  | { type: 'userUpdated'; user: User }

export const initialAuthState: AuthState = { phase: 'booting' }

export function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'booted':
      if (action.status.setupRequired) {
        return { phase: 'setup' }
      }
      if (action.status.authenticated && action.status.user) {
        if (action.status.mustChangePassword) {
          return { phase: 'mustChange', user: action.status.user }
        }
        return { phase: 'ready', user: action.status.user }
      }
      return { phase: 'anonymous' }
    case 'authenticated':
      if (action.mustChangePassword) {
        return { phase: 'mustChange', user: action.user }
      }
      return { phase: 'ready', user: action.user }
    case 'setupRequired':
      return { phase: 'setup' }
    case 'loggedOut':
      return { phase: 'anonymous' }
    case 'passwordChanged':
    case 'userUpdated':
      return { phase: 'ready', user: action.user }
    default:
      return state
  }
}
