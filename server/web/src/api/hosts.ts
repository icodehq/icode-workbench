import { request } from './client'
import type { Host } from '../types/host'

export function listHosts(): Promise<{ hosts: Host[] }> {
  return request<{ hosts: Host[] }>('/v1/hosts')
}
