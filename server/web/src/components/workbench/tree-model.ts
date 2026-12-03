import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'

export type WorkbenchSelection =
  | { kind: 'host'; host: Host }
  | { kind: 'repo'; host: Host; repo: Repo }

export type ParsedWorkbenchKey =
  | { kind: 'host'; hostId: string }
  | { kind: 'repo'; hostId: string; repoId: string }
  | { kind: 'empty'; hostId: string }

export interface RepoRow {
  key: string
  repo: Repo
  primary: string
  secondary: string
}

export interface HostRow {
  key: string
  host: Host
  repos: RepoRow[] | null
  empty: boolean
}

export function hostKey(hostId: string): string {
  return `host:${hostId}`
}

export function repoKey(hostId: string, repoId: string): string {
  return `repo:${hostId}:${repoId}`
}

export function emptyHostKey(hostId: string): string {
  return `empty:${hostId}`
}

export function parseWorkbenchKey(key: string): ParsedWorkbenchKey | null {
  if (key.startsWith('host:')) {
    const hostId = key.slice('host:'.length)
    return hostId ? { kind: 'host', hostId } : null
  }
  if (key.startsWith('repo:')) {
    const rest = key.slice('repo:'.length)
    const separator = rest.indexOf(':')
    if (separator <= 0 || separator === rest.length - 1) return null
    return {
      kind: 'repo',
      hostId: rest.slice(0, separator),
      repoId: rest.slice(separator + 1),
    }
  }
  if (key.startsWith('empty:')) {
    const hostId = key.slice('empty:'.length)
    return hostId ? { kind: 'empty', hostId } : null
  }
  return null
}

export function selectionKey(selection: WorkbenchSelection): string {
  return selection.kind === 'host'
    ? hostKey(selection.host.id)
    : repoKey(selection.host.id, selection.repo.id)
}

export function repoPrimaryLabel(repo: Repo): string {
  return repo.defaultBranch.trim() || repo.name.trim() || 'Unknown branch'
}

export function repoSecondaryLabel(repo: Repo): string {
  const primary = repoPrimaryLabel(repo)
  const name = repo.name.trim()
  return name && name !== primary ? name : ''
}

export function buildHostRows(
  hosts: Host[],
  reposByHost: Record<string, Repo[]>,
): HostRow[] {
  return hosts.map((host) => {
    const repos = reposByHost[host.id]
    return {
      key: hostKey(host.id),
      host,
      empty: repos !== undefined && repos.length === 0,
      repos: repos === undefined
        ? null
        : repos.map((repo) => ({
            key: repoKey(host.id, repo.id),
            repo,
            primary: repoPrimaryLabel(repo),
            secondary: repoSecondaryLabel(repo),
          })),
    }
  })
}

export function resolveSelection(
  key: string,
  hosts: Host[],
  reposByHost: Record<string, Repo[]>,
): WorkbenchSelection | null {
  const parsed = parseWorkbenchKey(key)
  if (!parsed || parsed.kind === 'empty') return null
  const host = hosts.find((entry) => entry.id === parsed.hostId)
  if (!host) return null
  if (parsed.kind === 'host') return { kind: 'host', host }
  const repo = reposByHost[parsed.hostId]?.find((entry) => entry.id === parsed.repoId)
  return repo ? { kind: 'repo', host, repo } : null
}
