import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react'
import * as api from '@shared/client/api/auth'
import { AUTH_EXPIRED_EVENT } from '@shared/client/api/client'
import { authReducer, initialAuthState, type AuthState } from './auth-state'
import type { User } from '@shared/client/types/auth'

interface AuthContextValue {
  state: AuthState
  bootError: string | null
  setup: (input: { adminToken: string; name: string; username: string; password: string }) => Promise<User>
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
  changePassword: (currentPassword: string, newPassword: string) => Promise<User>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, initialAuthState)
  const [bootError, setBootError] = useReducer(
    (_: string | null, value: string | null) => value,
    null as string | null,
  )

  const refresh = useCallback(async () => {
    try {
      const status = await api.getStatus()
      dispatch({ type: 'booted', status })
      setBootError(null)
    } catch (error) {
      setBootError(error instanceof Error ? error.message : 'Unable to reach icode-api')
      dispatch({ type: 'loggedOut' })
    }
  }, [])

  useEffect(() => {
    void refresh()
    const handleExpired = () => dispatch({ type: 'loggedOut' })
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired)
  }, [refresh])

  const setup = useCallback(async (input: { adminToken: string; name: string; username: string; password: string }) => {
    const user = await api.setupAdmin(input)
    dispatch({ type: 'authenticated', user, mustChangePassword: false })
    return user
  }, [])

  const login = useCallback(async (username: string, password: string) => {
    const result = await api.login(username, password)
    dispatch({ type: 'authenticated', user: result.user, mustChangePassword: result.mustChangePassword })
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.logout()
    } catch {
      // Local logout still wins when the session is already gone.
    } finally {
      dispatch({ type: 'loggedOut' })
    }
  }, [])

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const user = await api.changePassword(currentPassword, newPassword)
    dispatch({ type: 'passwordChanged', user })
    return user
  }, [])

  const value = useMemo(
    () => ({ state, bootError, setup, login, logout, changePassword, refresh }),
    [state, bootError, setup, login, logout, changePassword, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error('useAuth must be used inside AuthProvider')
  }
  return value
}
