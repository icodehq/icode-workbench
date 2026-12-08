import { request } from './client'

export interface BranchInfo {
  name: string
  fullName: string
  oid: string
  head: boolean
  local: boolean
}

export function listBranches(
  hostId: string,
  repoId: string,
  signal?: AbortSignal,
): Promise<BranchInfo[]> {
  return request<{ branches: BranchInfo[]; truncated?: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}/branches`,
    signal === undefined ? {} : { signal },
  ).then((result) => result.branches)
}
