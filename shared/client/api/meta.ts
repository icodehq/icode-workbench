import { request } from './client'

export interface UpdatePolicyView {
  targetVersion?: string
  mandatory?: boolean
  deadline?: string
  restricted?: boolean
  blockNewSessions?: boolean
  blockNewTurns?: boolean
  reason?: string
}

export interface ServerMeta {
  apiVersion: string
  protocolVersion: number
  supportedHostProtocol: { min: number; max: number }
  apiCompatibility?: { minClient: string; maxClient: string }
  architectureMinVersion?: string
  capabilities?: Record<string, boolean>
  update?: UpdatePolicyView
}

export function getMeta(signal?: AbortSignal): Promise<ServerMeta> {
  return request<ServerMeta>('/v1/meta', { signal })
}
