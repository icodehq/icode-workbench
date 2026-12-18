export interface MobileEndpoint {
  name: string
  address: string
  url: string
}

export interface MobileDevice {
  id: string
  name: string
  platform: string
  appVersion: string
  publicKey: string
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
  revoked: boolean
}

export interface MobileStatus {
  enabled: boolean
  listening: boolean
  address?: string
  port?: number
  instanceId: string
  fingerprint?: string
  endpoints: MobileEndpoint[]
  error?: string
  devices: MobileDevice[]
}

export interface MobilePairing {
  payload: string
  qrDataUrl: string
  expiresAt: string
  endpoints: MobileEndpoint[]
  fingerprint: string
}
