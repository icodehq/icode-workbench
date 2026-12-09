import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { repoKey } from './tree-model'

/** Replace a session snapshot in whichever worktree cache currently holds it. */
export function replaceSessionInMap(
  current: Record<string, Session[]>,
  session: Session,
): Record<string, Session[]> {
  let changed = false
  const next: Record<string, Session[]> = { ...current }
  for (const [key, sessions] of Object.entries(next)) {
    const index = sessions.findIndex((entry) => entry.id === session.id)
    if (index < 0) continue
    next[key] = sessions.map((entry) => (entry.id === session.id ? session : entry))
    changed = true
  }
  return changed ? next : current
}

/** Remove a session from its worktree cache. */
export function removeSessionFromMap(
  current: Record<string, Session[]>,
  sessionId: string,
): Record<string, Session[]> {
  let changed = false
  const next: Record<string, Session[]> = { ...current }
  for (const [key, sessions] of Object.entries(next)) {
    const filtered = sessions.filter((entry) => entry.id !== sessionId)
    if (filtered.length !== sessions.length) {
      next[key] = filtered
      changed = true
    }
  }
  return changed ? next : current
}

export function addSessionToMap(
  current: Record<string, Session[]>,
  worktreeKey: string,
  session: Session,
): Record<string, Session[]> {
  const existing = current[worktreeKey] ?? []
  if (existing.some((entry) => entry.id === session.id)) return current
  return { ...current, [worktreeKey]: [...existing, session] }
}

/**
 * Apply one live session snapshot. If the worktree's session list is loaded,
 * update the row in place or append a session created by another client; if it
 * is not loaded, leave the lazy cache alone.
 */
export function upsertSessionSnapshot(
  current: Record<string, Session[]>,
  session: Session,
): Record<string, Session[]> {
  let changed = false
  const next: Record<string, Session[]> = { ...current }
  for (const [key, sessions] of Object.entries(next)) {
    const index = sessions.findIndex((entry) => entry.id === session.id)
    if (index >= 0) {
      next[key] = sessions.map((entry) => (entry.id === session.id ? session : entry))
      changed = true
      continue
    }
    if (key.endsWith(`:${session.worktreeId}`)) {
      next[key] = [...sessions, session]
      changed = true
    }
  }
  return changed ? next : current
}

export function upsertWorktreeSnapshot(
  current: Record<string, Worktree[]>,
  hostId: string,
  worktree: Worktree,
): Record<string, Worktree[]> {
  const key = repoKey(hostId, worktree.repoId)
  const existing = current[key]
  if (existing === undefined) return current
  return { ...current, [key]: addWorktreeToList(existing, worktree) }
}

export function removeWorktreeSnapshot(
  current: Record<string, Worktree[]>,
  worktreeId: string,
): Record<string, Worktree[]> {
  let changed = false
  const next: Record<string, Worktree[]> = {}
  for (const [key, worktrees] of Object.entries(current)) {
    const filtered = worktrees.filter((entry) => entry.id !== worktreeId)
    if (filtered.length !== worktrees.length) changed = true
    next[key] = filtered
  }
  return changed ? next : current
}

export function upsertRepoSnapshot(
  current: Record<string, Repo[]>,
  hostId: string,
  repo: Repo,
): Record<string, Repo[]> {
  const existing = current[hostId]
  if (existing === undefined) return current
  return { ...current, [hostId]: addRepoToList(existing, repo) }
}

export function upsertFleetSession(
  current: Record<string, Session[]>,
  hostId: string,
  session: Session,
): Record<string, Session[]> {
  const existing = current[hostId] ?? []
  const index = existing.findIndex((entry) => entry.id === session.id)
  const next = index >= 0
    ? existing.map((entry) => (entry.id === session.id ? session : entry))
    : [...existing, session]
  return { ...current, [hostId]: next }
}

export function removeFleetSession(
  current: Record<string, Session[]>,
  sessionId: string,
): Record<string, Session[]> {
  let changed = false
  const next: Record<string, Session[]> = {}
  for (const [hostId, sessions] of Object.entries(current)) {
    const filtered = sessions.filter((entry) => entry.id !== sessionId)
    if (filtered.length !== sessions.length) changed = true
    next[hostId] = filtered
  }
  return changed ? next : current
}

export function addRepoToList(current: Repo[], repo: Repo): Repo[] {
  if (current.some((entry) => entry.id === repo.id)) {
    return current.map((entry) => (entry.id === repo.id ? repo : entry))
  }
  return [...current, repo]
}

export function renameRepoInList(current: Repo[], repo: Repo): Repo[] {
  return current.map((entry) => (entry.id === repo.id ? repo : entry))
}

export function addWorktreeToList(current: Worktree[], worktree: Worktree): Worktree[] {
  if (current.some((entry) => entry.id === worktree.id)) {
    return current.map((entry) => (entry.id === worktree.id ? worktree : entry))
  }
  return [...current, worktree]
}

export function removeWorktreeFromList(current: Worktree[], worktreeId: string): Worktree[] {
  return current.filter((entry) => entry.id !== worktreeId)
}

export function renameHostInList(current: Host[], host: Host): Host[] {
  return current.map((entry) => (entry.id === host.id ? host : entry))
}

