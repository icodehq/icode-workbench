/**
 * Per-client sidebar ordering. Rows keep a natural order from the host until a
 * person drags them; the stored order is sparse and new ids append naturally.
 * Persistence is browser-local (the desktop shell and each browser have their
 * own storage), matching the per-window workbench preferences.
 */

export interface SidebarOrder {
  /** Host ids in display order. */
  hosts: string[]
  /** Host id -> repository ids. */
  projects: Record<string, string[]>
  /** Repository id -> managed worktree ids (the primary stays first). */
  worktrees: Record<string, string[]>
  /** Worktree id -> session ids. */
  sessions: Record<string, string[]>
}

export type SidebarScope =
  | { kind: 'hosts' }
  | { kind: 'projects'; hostId: string }
  | { kind: 'worktrees'; repoId: string }
  | { kind: 'sessions'; worktreeId: string }

export const SIDEBAR_ORDER_KEY = 'icode.sidebar.order.v1'

export function emptySidebarOrder(): SidebarOrder {
  return { hosts: [], projects: {}, worktrees: {}, sessions: {} }
}

function stringIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))]
}

function records(value: unknown): Record<string, string[]> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key.length === 0) continue
    const ids = stringIds(entry)
    if (ids.length > 0) out[key] = ids
  }
  return out
}

function normalize(value: unknown): SidebarOrder {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return emptySidebarOrder()
  }
  const record = value as Partial<SidebarOrder>
  return {
    hosts: stringIds(record.hosts),
    projects: records(record.projects),
    worktrees: records(record.worktrees),
    sessions: records(record.sessions),
  }
}

function storage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function loadSidebarOrder(store: Storage | undefined = storage()): SidebarOrder {
  try {
    const raw = store?.getItem(SIDEBAR_ORDER_KEY)
    if (raw === null || raw === undefined || raw === '') return emptySidebarOrder()
    return normalize(JSON.parse(raw))
  } catch {
    return emptySidebarOrder()
  }
}

export function saveSidebarOrder(
  order: SidebarOrder,
  store: Storage | undefined = storage(),
): void {
  try {
    store?.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(order))
  } catch {
    // A blocked store must not prevent reordering this session.
  }
}

/** Stored ids that still exist come first, in stored order; the rest follow. */
export function orderIds(ids: readonly string[], stored: readonly string[] | undefined): string[] {
  if (stored === undefined || stored.length === 0) return [...ids]
  const live = new Set(ids)
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of stored) {
    if (live.has(id) && !seen.has(id)) {
      out.push(id)
      seen.add(id)
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) {
      out.push(id)
      seen.add(id)
    }
  }
  return out
}

/** Move one id before or after another inside an already-ordered list. */
export function moveId(
  ids: readonly string[],
  sourceId: string,
  targetId: string,
  after: boolean,
): string[] {
  if (sourceId === targetId) return [...ids]
  const source = ids.indexOf(sourceId)
  if (source < 0) return [...ids]
  const next = [...ids]
  next.splice(source, 1)
  const target = next.indexOf(targetId)
  if (target < 0) return [...ids]
  next.splice(after ? target + 1 : target, 0, sourceId)
  return next
}

export function scopedOrder(order: SidebarOrder, scope: SidebarScope): string[] {
  switch (scope.kind) {
    case 'hosts': return order.hosts
    case 'projects': return order.projects[scope.hostId] ?? []
    case 'worktrees': return order.worktrees[scope.repoId] ?? []
    case 'sessions': return order.sessions[scope.worktreeId] ?? []
  }
}

export function withScopedOrder(
  order: SidebarOrder,
  scope: SidebarScope,
  ids: readonly string[],
): SidebarOrder {
  switch (scope.kind) {
    case 'hosts':
      return { ...order, hosts: [...ids] }
    case 'projects':
      return { ...order, projects: { ...order.projects, [scope.hostId]: [...ids] } }
    case 'worktrees':
      return { ...order, worktrees: { ...order.worktrees, [scope.repoId]: [...ids] } }
    case 'sessions':
      return { ...order, sessions: { ...order.sessions, [scope.worktreeId]: [...ids] } }
  }
}

/**
 * Move a row within its scope. `naturalIds` is the scope's current full order
 * (including ids that were never reordered), so the result is a dense order for
 * the rows that exist now.
 */
export function moveSidebarOrder(
  order: SidebarOrder,
  scope: SidebarScope,
  naturalIds: readonly string[],
  sourceId: string,
  targetId: string,
  after: boolean,
): SidebarOrder {
  const current = orderIds(naturalIds, scopedOrder(order, scope))
  const next = moveId(current, sourceId, targetId, after)
  return withScopedOrder(order, scope, next)
}
