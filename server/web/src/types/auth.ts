import type { User } from './user'

export type { Role, User, UserStatus } from './user'

export interface AuthStatus {
  setupRequired: boolean
  authenticated: boolean
  user?: User
  mustChangePassword?: boolean
}
