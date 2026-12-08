import type { GitStatus, GitStatusArea, GitStatusEntry } from '@shared/client/types/git'
import { translate } from '../i18n'

export type ReviewTab = 'files' | 'changes' | 'history'
export type ReviewScope = 'staged' | 'unstaged' | 'untracked' | 'conflict'
export type ChangeTone = 'success' | 'danger' | 'warning' | 'accent' | 'muted'

export const REVIEW_TABS: readonly ReviewTab[] = ['files', 'changes', 'history']

export function isReviewTab(value: unknown): value is ReviewTab {
  return value === 'files' || value === 'changes' || value === 'history'
}

export function scopeForArea(area: GitStatusArea): ReviewScope {
  return area === 'conflicted' ? 'conflict' : area
}

export function scopeLabel(scope: ReviewScope): string {
  switch (scope) {
    case 'staged': return translate('Staged')
    case 'unstaged': return translate('Changes')
    case 'untracked': return translate('Untracked')
    case 'conflict': return translate('Conflict')
  }
}

export function statusLetter(entry: GitStatusEntry): string {
  switch (entry.status) {
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    case 'unmerged':
      return 'C'
    case 'untracked':
      return 'U'
    default:
      return 'M'
  }
}

export function statusTone(entry: GitStatusEntry): ChangeTone {
  switch (entry.status) {
    case 'untracked':
    case 'added':
      return 'success'
    case 'deleted':
    case 'unmerged':
      return 'danger'
    case 'renamed':
    case 'copied':
      return 'accent'
    default:
      return 'warning'
  }
}

export interface ChangeGroup {
  area: GitStatusArea
  entries: GitStatusEntry[]
}

/** Groups in review order: conflicts, staged, working changes, untracked. */
export function changeGroups(status: GitStatus | null): ChangeGroup[] {
  if (status === null) return []
  return [
    { area: 'conflicted' as const, entries: status.conflicted },
    { area: 'staged' as const, entries: status.staged },
    { area: 'unstaged' as const, entries: status.unstaged },
    { area: 'untracked' as const, entries: status.untracked },
  ].filter((group) => group.entries.length > 0)
}

export function totalChangeCount(status: GitStatus | null): number {
  if (status === null) return 0
  return status.conflicted.length
    + status.staged.length
    + status.unstaged.length
    + status.untracked.length
}

/**
 * One row per path for the Files tab. When a file is both staged and edited
 * again, the working-tree entry wins because that is the version people mean
 * when they say "the file".
 */
export function uniqueChangedFiles(status: GitStatus | null): GitStatusEntry[] {
  if (status === null) return []
  const byPath = new Map<string, GitStatusEntry>()
  const priority: GitStatusEntry[][] = [
    status.conflicted,
    status.unstaged,
    status.staged,
    status.untracked,
  ]
  for (const entries of priority) {
    for (const entry of entries) {
      if (!byPath.has(entry.path)) byPath.set(entry.path, entry)
    }
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path))
}

export function pathParts(path: string): { name: string; directory: string } {
  const parts = path.split('/').filter(Boolean)
  if (parts.length === 0) return { name: path, directory: '' }
  return {
    name: parts[parts.length - 1]!,
    directory: parts.slice(0, -1).join('/'),
  }
}

/** Commit times arrive as Unix seconds (not milliseconds). */
export function commitAge(seconds: number, now = Date.now()): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const elapsed = Math.max(0, Math.floor(now / 1000 - seconds))
  if (elapsed < 60) return translate('just now')
  if (elapsed < 3600) return translate('{n}m ago', { n: Math.floor(elapsed / 60) })
  if (elapsed < 86_400) return translate('{n}h ago', { n: Math.floor(elapsed / 3600) })
  if (elapsed < 86_400 * 30) return translate('{n}d ago', { n: Math.floor(elapsed / 86_400) })
  if (elapsed < 86_400 * 365) return translate('{n}mo ago', { n: Math.floor(elapsed / (86_400 * 30)) })
  return translate('{n}y ago', { n: Math.floor(elapsed / (86_400 * 365)) })
}
