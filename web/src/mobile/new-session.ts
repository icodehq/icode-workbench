import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'

export interface WorktreeOption {
  host: Host
  repo: Repo
  worktree: Worktree
}

export function optionKey(option: WorktreeOption): string {
  return `${option.host.id}:${option.worktree.id}`
}

/** Branch name when there is one, otherwise the checkout folder name. */
export function worktreeLabel(option: WorktreeOption): string {
  const branch = option.worktree.branch.trim()
  if (branch !== '') return branch
  const segments = option.worktree.path.split(/[\\/]+/).filter(Boolean)
  return segments[segments.length - 1] ?? option.repo.name
}

/** Ready worktrees first, then most recently touched. */
export function sortWorktreeOptions(options: WorktreeOption[]): WorktreeOption[] {
  return [...options].sort((left, right) => {
    const leftReady = left.worktree.state === 'ready'
    const rightReady = right.worktree.state === 'ready'
    if (leftReady !== rightReady) return leftReady ? -1 : 1
    return Date.parse(right.worktree.updatedAt) - Date.parse(left.worktree.updatedAt)
  })
}
