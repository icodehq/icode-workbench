import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'

export type WorkbenchSelection =
  | { kind: 'host'; host: Host }
  | { kind: 'repo'; host: Host; repo: Repo }
  | { kind: 'worktree'; host: Host; repo: Repo; worktree: Worktree }

export type ParsedWorkbenchKey =
  | { kind: 'host'; hostId: string }
  | { kind: 'repo'; hostId: string; repoId: string }
  | { kind: 'worktree'; hostId: string; repoId: string; worktreeId: string }
  | { kind: 'empty-host'; hostId: string }
  | { kind: 'empty-worktrees'; hostId: string; repoId: string }

export type WorktreeStateTone = 'success' | 'processing' | 'warning'

export interface WorktreeRow {
  key: string
  worktree: Worktree
  label: string
  isPrimary: boolean
  stateLabel: string
  stateTone: WorktreeStateTone
}

export interface RepoRow {
  key: string
  repo: Repo
  primary: string
  secondary: string
  worktrees: WorktreeRow[] | null
  emptyWorktrees: boolean
  truncatedWorktrees: boolean
  missingPrimary: boolean
}

export interface HostRow {
  key: string
  host: Host
  repos: RepoRow[] | null
  emptyRepos: boolean
}

export interface WorkbenchData {
  hosts: Host[]
  reposByHost: Record<string, Repo[]>
  worktreesByRepo: Record<string, Worktree[]>
  truncatedByRepo: Record<string, boolean>
}

export function hostKey(hostId: string): string {
  return `host:${hostId}`
}

export function repoKey(hostId: string, repoId: string): string {
  return `repo:${hostId}:${repoId}`
}

export function worktreeKey(hostId: string, repoId: string, worktreeId: string): string {
  return `worktree:${hostId}:${repoId}:${worktreeId}`
}

export function emptyHostKey(hostId: string): string {
  return `empty-host:${hostId}`
}

export function emptyWorktreesKey(hostId: string, repoId: string): string {
  return `empty-worktrees:${hostId}:${repoId}`
}

export function missingPrimaryKey(hostId: string, repoId: string): string {
  return `missing-primary:${hostId}:${repoId}`
}

export function truncatedWorktreesKey(hostId: string, repoId: string): string {
  return `truncated-worktrees:${hostId}:${repoId}`
}

export function parseWorkbenchKey(key: string): ParsedWorkbenchKey | null {
  const parts = key.split(':')
  if (parts[0] === 'host' && parts.length === 2 && parts[1]) {
    return { kind: 'host', hostId: parts[1] }
  }
  if (parts[0] === 'repo' && parts.length === 3 && parts[1] && parts[2]) {
    return { kind: 'repo', hostId: parts[1], repoId: parts[2] }
  }
  if (parts[0] === 'worktree' && parts.length === 4 && parts[1] && parts[2] && parts[3]) {
    return { kind: 'worktree', hostId: parts[1], repoId: parts[2], worktreeId: parts[3] }
  }
  if (parts[0] === 'empty-host' && parts.length === 2 && parts[1]) {
    return { kind: 'empty-host', hostId: parts[1] }
  }
  if (parts[0] === 'empty-worktrees' && parts.length === 3 && parts[1] && parts[2]) {
    return { kind: 'empty-worktrees', hostId: parts[1], repoId: parts[2] }
  }
  return null
}

export function selectionKey(selection: WorkbenchSelection): string {
  if (selection.kind === 'host') return hostKey(selection.host.id)
  if (selection.kind === 'repo') return repoKey(selection.host.id, selection.repo.id)
  return worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id)
}

export function repoPrimaryLabel(repo: Repo): string {
  return repo.defaultBranch.trim() || repo.name.trim() || 'Unknown branch'
}

export function repoSecondaryLabel(repo: Repo): string {
  const primary = repoPrimaryLabel(repo)
  const name = repo.name.trim()
  return name && name !== primary ? name : ''
}

export function worktreePrimaryLabel(worktree: Worktree): string {
  return worktree.branch.trim() || pathBasename(worktree.path) || 'Detached worktree'
}

export function worktreeBranchLabel(worktree: Worktree): string {
  return worktree.branch.trim() || 'Detached'
}

export function worktreeKindLabel(worktree: Worktree): string {
  if (worktree.kind === 'primary') return 'Primary checkout'
  if (worktree.kind === 'managed') return 'Managed worktree'
  return 'Worktree'
}

export function worktreeStateLabel(state: string): string {
  switch (state) {
    case 'creating': return 'Creating'
    case 'ready': return 'Ready'
    case 'removing': return 'Removing'
    case 'missing': return 'Missing'
    case 'inconsistent': return 'Inconsistent'
    default:
      return state ? state.charAt(0).toUpperCase() + state.slice(1) : 'Unknown'
  }
}

export function worktreeStateTone(state: string): WorktreeStateTone {
  if (state === 'ready') return 'success'
  if (state === 'creating' || state === 'removing') return 'processing'
  return 'warning'
}

export function buildHostRows(data: WorkbenchData): HostRow[] {
  return data.hosts.map((host) => {
    const repos = data.reposByHost[host.id]
    return {
      key: hostKey(host.id),
      host,
      emptyRepos: repos !== undefined && repos.length === 0,
      repos: repos === undefined
        ? null
        : repos.map((repo) => buildRepoRow(host, repo, data)),
    }
  })
}

function buildRepoRow(host: Host, repo: Repo, data: WorkbenchData): RepoRow {
  const key = repoKey(host.id, repo.id)
  const worktrees = data.worktreesByRepo[key]
  const truncated = data.truncatedByRepo[key] === true
  const ordered = worktrees === undefined ? null : orderWorktrees(worktrees)
  return {
    key,
    repo,
    primary: repoPrimaryLabel(repo),
    secondary: repoSecondaryLabel(repo),
    worktrees: ordered === null
      ? null
      : ordered.map((worktree) => ({
          key: worktreeKey(host.id, repo.id, worktree.id),
          worktree,
          label: worktreePrimaryLabel(worktree),
          isPrimary: worktree.kind === 'primary',
          stateLabel: worktreeStateLabel(worktree.state),
          stateTone: worktreeStateTone(worktree.state),
        })),
    emptyWorktrees: ordered !== null && ordered.length === 0,
    truncatedWorktrees: truncated,
    missingPrimary: ordered !== null
      && !truncated
      && ordered.length > 0
      && !ordered.some((worktree) => worktree.kind === 'primary'),
  }
}

function orderWorktrees(worktrees: Worktree[]): Worktree[] {
  return [...worktrees].sort((left, right) => {
    if (left.kind === right.kind) return 0
    if (left.kind === 'primary') return -1
    if (right.kind === 'primary') return 1
    return 0
  })
}

export function resolveSelection(
  key: string,
  data: WorkbenchData,
): WorkbenchSelection | null {
  const parsed = parseWorkbenchKey(key)
  if (!parsed || parsed.kind === 'empty-host' || parsed.kind === 'empty-worktrees') return null
  const host = data.hosts.find((entry) => entry.id === parsed.hostId)
  if (!host) return null
  if (parsed.kind === 'host') return { kind: 'host', host }

  const repo = data.reposByHost[parsed.hostId]?.find((entry) => entry.id === parsed.repoId)
  if (!repo) return null
  if (parsed.kind === 'repo') return { kind: 'repo', host, repo }

  const repoKeyValue = repoKey(parsed.hostId, parsed.repoId)
  const worktree = data.worktreesByRepo[repoKeyValue]?.find((entry) => entry.id === parsed.worktreeId)
  return worktree ? { kind: 'worktree', host, repo, worktree } : null
}

function pathBasename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}
