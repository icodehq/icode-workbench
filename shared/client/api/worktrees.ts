import { request } from './client'
import type {
  Worktree,
  WorktreeRemovalPreview,
  WorktreeRemovalResult,
} from '../types/worktree'

export function listWorktrees(
  hostId: string,
  repoId: string,
): Promise<{ worktrees: Worktree[]; truncated: boolean }> {
  return request<{ worktrees: Worktree[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}/worktrees`,
  )
}

export function getWorktree(
  hostId: string,
  worktreeId: string,
): Promise<{ worktree: Worktree }> {
  return request<{ worktree: Worktree }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}`,
  )
}

export function createWorktree(
  hostId: string,
  repoId: string,
  input: { branch?: string; baseRef?: string },
): Promise<{ worktree: Worktree }> {
  return request<{ worktree: Worktree }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/repos/${encodeURIComponent(repoId)}/worktrees`,
    { method: 'POST', body: input },
  )
}

export function previewWorktreeRemoval(
  hostId: string,
  worktreeId: string,
): Promise<WorktreeRemovalPreview> {
  return request<WorktreeRemovalPreview>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/removalPreview`,
  )
}

export function removeWorktree(
  hostId: string,
  worktreeId: string,
  deleteBranch: boolean,
  removeSessions = false,
): Promise<{ result: WorktreeRemovalResult }> {
  const query = new URLSearchParams({
    deleteBranch: String(deleteBranch),
    removeSessions: String(removeSessions),
  })
  return request<{ result: WorktreeRemovalResult }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}?${query.toString()}`,
    { method: 'DELETE' },
  )
}
