import { request } from './client'
import type { Repo } from '../types/repo'

export function listRepos(hostId: string): Promise<{ repositories: Repo[] }> {
  return request<{ repositories: Repo[] }>(`/v1/hosts/${encodeURIComponent(hostId)}/repos`)
}
