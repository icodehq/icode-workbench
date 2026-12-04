import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Session } from '../../types/session'
import type { Worktree } from '../../types/worktree'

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

