export type Role = 'admin' | 'member'
export type UserStatus = 'active' | 'disabled'

export interface User {
  id: string
  name: string
  username: string
  role: Role
  status: UserStatus
  mustChangePassword: boolean
  createdAt: string
  updatedAt: string
  lastLoginAt: string | null
}

export interface AuthStatus {
  setupRequired: boolean
  authenticated: boolean
  user?: User
  mustChangePassword?: boolean
}
