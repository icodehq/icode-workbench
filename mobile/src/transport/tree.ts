import type { HostClient } from './host-client'

export interface HostSummary {
  id: string
  name: string
  online: boolean
  platform: string
  arch: string
  version: string
  revoked: boolean
  lastSeenAt: string | null
}

export interface RepoSummary {
  id: string
  path: string
  name: string
  defaultBranch: string
  available: boolean
  problem?: string
}

export interface WorktreeSummary {
  id: string
  repoId: string
  kind: 'primary' | 'managed'
  path: string
  branch: string
  state: string
  locked: boolean
}

export interface SessionSummary {
  id: string
  worktreeId: string
  title: string
  kind?: string
  harness: string
  cwd?: string
  providerId?: string
  state: string
  exitCode?: number | null
  exitRequested?: boolean
  error?: { code: string; message: string } | null
  resumeAvailable?: boolean
  exitedAt?: string | null
  attentionAcked?: boolean
  createdAt?: string
  activity?: {
    state?: string
    unread?: boolean
    outcome?: string | null
    attentionKind?: string | null
    since?: number
    source?: string
    message?: string | null
  }
  updatedAt: string
}

export interface RepoNode {
  repo: RepoSummary
  worktrees: WorktreeNode[]
  error?: string
}

export interface WorktreeNode {
  worktree: WorktreeSummary
  sessions: SessionSummary[]
}

export interface HostNode {
  host: HostSummary
  repos: RepoNode[]
  error?: string
}

function messageOf(cause: unknown): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : 'Unable to load.'
}

export async function loadInstanceTree(client: HostClient): Promise<HostNode[]> {
  const hostsResponse = await client.request<{ hosts: HostSummary[] | null }>('/m/v1/hosts')
  const hosts = (hostsResponse.hosts ?? []).filter((host) => !host.revoked)
  return Promise.all(hosts.map((host) => loadHostNode(client, host)))
}

async function loadHostNode(client: HostClient, host: HostSummary): Promise<HostNode> {
  if (!host.online) return { host, repos: [] }
  const hostId = encodeURIComponent(host.id)
  try {
    const response = await client.request<{ repositories: RepoSummary[] | null }>(
      `/m/v1/hosts/${hostId}/repos`,
    )
    const repos = response.repositories ?? []
    return {
      host,
      repos: await Promise.all(repos.map((repo) => loadRepoNode(client, hostId, repo))),
    }
  } catch (cause) {
    return { host, repos: [], error: messageOf(cause) }
  }
}

async function loadRepoNode(client: HostClient, hostId: string, repo: RepoSummary): Promise<RepoNode> {
  if (!repo.available) return { repo, worktrees: [] }
  try {
    const response = await client.request<{ worktrees: WorktreeSummary[] | null }>(
      `/m/v1/hosts/${hostId}/repos/${encodeURIComponent(repo.id)}/worktrees`,
    )
    const worktrees = (response.worktrees ?? []).filter((worktree) => worktree.state !== 'removing')
    return {
      repo,
      worktrees: await Promise.all(worktrees.map((worktree) => loadWorktreeNode(client, hostId, worktree))),
    }
  } catch (cause) {
    return { repo, worktrees: [], error: messageOf(cause) }
  }
}

async function loadWorktreeNode(
  client: HostClient,
  hostId: string,
  worktree: WorktreeSummary,
): Promise<WorktreeNode> {
  try {
    const response = await client.request<{ sessions: SessionSummary[] | null }>(
      `/m/v1/hosts/${hostId}/sessions?worktreeId=${encodeURIComponent(worktree.id)}`,
    )
    return { worktree, sessions: response.sessions ?? [] }
  } catch {
    return { worktree, sessions: [] }
  }
}
