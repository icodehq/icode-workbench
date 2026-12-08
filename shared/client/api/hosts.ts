import { request } from './client'
import type { Host } from '../types/host'

export function listHosts(): Promise<{ hosts: Host[] }> {
  return request<{ hosts: Host[] }>('/v1/hosts')
}

export function renameHost(hostId: string, name: string): Promise<{ host: Host }> {
  return request<{ host: Host }>(`/v1/hosts/${encodeURIComponent(hostId)}`, {
    method: 'PATCH',
    body: { name },
  })
}

export function revokeHost(hostId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/v1/hosts/${encodeURIComponent(hostId)}`, {
    method: 'DELETE',
  })
}
