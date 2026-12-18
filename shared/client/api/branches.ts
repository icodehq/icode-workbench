import { request } from './client'

export interface BranchInfo {
  name: string
  fullName: string
  oid: string
  head: boolean
  local: boolean
}

export interface ListBranchesOptions {
  includeRemotes?: boolean
  signal?: AbortSignal
}

export function listBranches(
  hostId: string,
  repoId: string,
  options: ListBranchesOptions = {},
): Promise<BranchInfo[]> {
  const query = options.includeRemotes === true ? '?includeRemotes=true' : ''
  return request<{ branches: BranchInfo[]; truncated?: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}/branches${query}`,
    options.signal === undefined ? {} : { signal: options.signal },
  ).then((result) => result.branches)
}
