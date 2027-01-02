import { request } from './client'
import type {
  BrowseResult,
  RepoInspection,
} from '../types/onboarding'
import type { Repo } from '../types/repo'

export function listRepos(hostId: string): Promise<{ repositories: Repo[] }> {
  return request<{ repositories: Repo[] }>(`/v1/hosts/${encodeURIComponent(hostId)}/repos`)
}

export function getRepo(hostId: string, repoId: string): Promise<{ repo: Repo }> {
  return request<{ repo: Repo }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}`,
  )
}

export function browseDirectories(
  hostId: string,
  options: { path?: string; showHidden?: boolean; signal?: AbortSignal } = {},
): Promise<BrowseResult> {
  const body: { path?: string; showHidden?: boolean } = {}
  if (options.path !== undefined && options.path.length > 0) body.path = options.path
  if (options.showHidden === true) body.showHidden = true
  return request<BrowseResult>(`/v1/hosts/${encodeURIComponent(hostId)}/fs/browse`, {
    method: 'POST',
    body,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  })
}

export function inspectRepo(hostId: string, path: string): Promise<RepoInspection> {
  return request<RepoInspection>(`/v1/hosts/${encodeURIComponent(hostId)}/repos/inspect`, {
    method: 'POST',
    body: { path },
  })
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

export interface UpdateRepoInput {
  name?: string
  defaultBranch?: string
}

/** Partially updates a repository; omitted fields are left unchanged. */
export function updateRepo(
  hostId: string,
  repoId: string,
  input: UpdateRepoInput,
): Promise<{ repo: Repo }> {
  const body: UpdateRepoInput = {}
  if (input.name !== undefined) body.name = input.name
  if (input.defaultBranch !== undefined) body.defaultBranch = input.defaultBranch
  return request<{ repo: Repo }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}`,
    { method: 'PATCH', body },
  )
}

export function renameRepo(
  hostId: string,
  repoId: string,
  name: string,
): Promise<{ repo: Repo }> {
  return updateRepo(hostId, repoId, { name })
}

export function persistCloneCredential(
  hostId: string,
  input: {
    operationId?: string
    repoId?: string
    mode: 'store' | 'ssh' | 'skip'
    sshUrl?: string
  },
): Promise<{ status: string }> {
  return request<{ status: string }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/credentialPersist`,
    { method: 'POST', body: input },
  )
}

export function removeRepo(hostId: string, repoId: string): Promise<{ repoId: string }> {
  return request<{ repoId: string }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}`,
    { method: 'DELETE' },
  )
}
