import type { HostClient } from './host-client'
import type {
  HostSummary,
  RepoSummary,
  SessionSummary,
  WorktreeSummary,
} from './tree'

export interface FleetWorktree {
  worktree: WorktreeSummary
  repoName: string
}

export interface FleetSnapshot {
  hosts: HostSummary[]
  sessionsByHost: Record<string, SessionSummary[]>
  reposByHost: Record<string, RepoSummary[]>
  worktreesByHost: Record<string, FleetWorktree[]>
}

/**
 * Paired desktop fleet state: hosts, their repositories and worktrees, and
 * every session on each online host. Used by the Inbox and Hosts tabs.
 */
export async function loadFleet(client: HostClient): Promise<FleetSnapshot> {
  const response = await client.request<{ hosts: HostSummary[] | null }>('/m/v1/hosts')
  const hosts = (response.hosts ?? []).filter((host) => !host.revoked)
  const sessionsByHost: Record<string, SessionSummary[]> = {}
  const reposByHost: Record<string, RepoSummary[]> = {}
  const worktreesByHost: Record<string, FleetWorktree[]> = {}

  await Promise.all(hosts.filter((host) => host.online).map(async (host) => {
    const hostId = encodeURIComponent(host.id)
    try {
      const [reposResponse, sessionsResponse] = await Promise.all([
        client.request<{ repositories: RepoSummary[] | null }>(`/m/v1/hosts/${hostId}/repos`),
        client.request<{ sessions: SessionSummary[] | null }>(`/m/v1/hosts/${hostId}/sessions`),
      ])
      const repos = reposResponse.repositories ?? []
      reposByHost[host.id] = repos
      sessionsByHost[host.id] = sessionsResponse.sessions ?? []
      const worktrees: FleetWorktree[] = []
      await Promise.all(repos.filter((repo) => repo.available).map(async (repo) => {
        try {
          const result = await client.request<{ worktrees: WorktreeSummary[] | null }>(
            `/m/v1/hosts/${hostId}/repos/${encodeURIComponent(repo.id)}/worktrees`,
          )
          for (const worktree of result.worktrees ?? []) {
            if (worktree.state === 'removing') continue
            worktrees.push({ worktree, repoName: repo.name })
          }
        } catch {
          // A single unavailable repository should not hide the rest of the host.
        }
      }))
      worktreesByHost[host.id] = worktrees
    } catch {
      sessionsByHost[host.id] = []
      reposByHost[host.id] = []
      worktreesByHost[host.id] = []
    }
  }))

  return { hosts, sessionsByHost, reposByHost, worktreesByHost }
}
