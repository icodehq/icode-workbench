import { request } from './client'
import type { Repo } from '../types/repo'

export function listRepos(hostId: string): Promise<{ repositories: Repo[] }> {
  return request<{ repositories: Repo[] }>(`/v1/hosts/${encodeURIComponent(hostId)}/repos`)
}

export function createRepo(
  hostId: string,
  input: { path: string; name?: string; defaultBranch?: string },
): Promise<{ repo: Repo }> {
  return request<{ repo: Repo }>(`/v1/hosts/${encodeURIComponent(hostId)}/repos`, {
    method: 'POST',
    body: input,
  })
}

export function renameRepo(
  hostId: string,
  repoId: string,
  name: string,
): Promise<{ repo: Repo }> {
  return request<{ repo: Repo }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}`,
    { method: 'PATCH', body: { name } },
  )
}
