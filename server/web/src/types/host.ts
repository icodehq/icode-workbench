export interface Host {
  id: string
  name: string
  online: boolean
  platform: string
  arch: string
  version: string
  revoked: boolean
  lastSeenAt: string | null
}
