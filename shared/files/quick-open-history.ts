const STORAGE_KEY = 'icode.quick-open-history.v1'
const MAX_SCOPES = 64
const MAX_FILES = 100
const EMPTY_HISTORY: readonly string[] = []

let histories: Map<string, readonly string[]> | null = null

function historyMap(): Map<string, readonly string[]> {
  if (histories !== null) return histories
  histories = new Map()
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(saved)) {
      for (const entry of saved.slice(-MAX_SCOPES)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1])) {
          histories.set(
            entry[0],
            entry[1]
              .filter((path: unknown): path is string => typeof path === 'string')
              .slice(0, MAX_FILES),
          )
        }
      }
    }
  } catch {
    // Storage may be unavailable; history stays session-local.
  }
  return histories
}

function scopeKey(hostId: string, worktreeId: string): string {
  return `${hostId}\u0000${worktreeId}`
}

function saveHistory(map: Map<string, readonly string[]>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...map].slice(-MAX_SCOPES)))
  } catch {
    // Storage may be unavailable; the in-memory map still serves this session.
  }
}

export function readQuickOpenHistory(hostId: string, worktreeId: string): readonly string[] {
  return historyMap().get(scopeKey(hostId, worktreeId)) ?? EMPTY_HISTORY
}

/** Test seam: clear the in-memory cache so localStorage is read again. */
export function resetQuickOpenHistoryCache(): void {
  histories = null
}

export function recordQuickOpenHistory(hostId: string, worktreeId: string, path: string): void {
  const normalized = path.trim()
  if (normalized === '') return
  const map = historyMap()
  const scope = scopeKey(hostId, worktreeId)
  const previous = map.get(scope) ?? EMPTY_HISTORY
  if (previous[0] === normalized) return
  map.delete(scope)
  map.set(scope, [normalized, ...previous.filter((entry) => entry !== normalized)].slice(0, MAX_FILES))
  saveHistory(map)
}
