import { request } from './client'
import type { Worktree } from '../types/worktree'

export function listWorktrees(
  hostId: string,
  repoId: string,
): Promise<{ worktrees: Worktree[]; truncated: boolean }> {
  return request<{ worktrees: Worktree[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}/worktrees`,
  )
}
