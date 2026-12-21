import type { GitStatus, GitStatusEntry, GitStatusKind } from '@shared/client/types/git'
import type { ReviewScope, ReviewThread } from '@shared/client/types/review'

export interface ReviewFileSection {
  /** Stable identity for one file diff in one scope. */
  key: string
  path: string
  oldPath?: string
  scope: ReviewScope
  status?: GitStatusKind
}

const AREA_SCOPE: Record<GitStatusEntry['area'], ReviewScope> = {
  conflicted: 'conflict',
  staged: 'staged',
  unstaged: 'unstaged',
  untracked: 'untracked',
}

function sectionKey(path: string, scope: ReviewScope): string {
  return `${scope}\u0000${path}`
}

/**
 * Every file diff to show in the combined "All changes" view. Status entries
 * come first in Changes order; a path with both staged and unstaged changes
 * yields one section per scope so neither half is hidden. Threads on files
 * that no longer appear in status still get a section so their notes remain
 * reachable (usually as outdated threads).
 */
export function reviewFileSections(
  status: GitStatus | null,
  threads: readonly ReviewThread[],
): ReviewFileSection[] {
  const sections: ReviewFileSection[] = []
  const seen = new Set<string>()

  function push(path: string, scope: ReviewScope, options: { status?: GitStatusKind; oldPath?: string } = {}): void {
    const key = sectionKey(path, scope)
    if (seen.has(key)) return
    seen.add(key)
    sections.push({
      key,
      path,
      ...(options.oldPath !== undefined && options.oldPath !== '' ? { oldPath: options.oldPath } : {}),
      scope,
      ...(options.status !== undefined ? { status: options.status } : {}),
    })
  }

  if (status !== null) {
    for (const group of [status.conflicted, status.staged, status.unstaged, status.untracked]) {
      for (const entry of group) {
        push(entry.path, AREA_SCOPE[entry.area], {
          status: entry.status,
          oldPath: entry.oldPath,
        })
      }
    }
  }

  const threadOnly = new Map<string, ReviewThread>()
  for (const thread of threads) {
    if (thread.resolvedAt !== undefined) continue
    const key = sectionKey(thread.filePath, thread.scope)
    if (seen.has(key)) continue
    // A file can move between staged/unstaged/untracked scopes while a thread
    // stays attached to its content. Only create a thread-only section when no
    // section already covers this path in any scope.
    const covered = sections.some((section) =>
      section.path === thread.filePath
      || (section.oldPath !== undefined && section.oldPath === thread.filePath))
    if (covered) continue
    threadOnly.set(key, thread)
  }
  for (const thread of [...threadOnly.values()].sort((left, right) =>
    left.filePath.localeCompare(right.filePath) || left.scope.localeCompare(right.scope))) {
    push(thread.filePath, thread.scope, { oldPath: thread.oldPath })
  }

  return sections
}



/**
 * Pick the diff scope that currently contains a thread's file. Prefer the
 * recorded scope, then fall back to wherever staging moved the file.
 */
export function scopeForThread(
  status: GitStatus | null,
  thread: Pick<ReviewThread, 'filePath' | 'oldPath' | 'scope'>,
): ReviewScope {
  if (status === null) return thread.scope
  const entries: GitStatusEntry[] = [
    ...status.conflicted,
    ...status.staged,
    ...status.unstaged,
    ...status.untracked,
  ]
  const matches = entries.filter((entry) =>
    entry.path === thread.filePath
    || entry.path === thread.oldPath
    || (entry.oldPath !== undefined && (entry.oldPath === thread.filePath || entry.oldPath === thread.oldPath)))
  if (matches.length === 0) return thread.scope
  const exact = matches.find((entry) => AREA_SCOPE[entry.area] === thread.scope)
  const chosen = exact ?? matches[0]
  return chosen === undefined ? thread.scope : AREA_SCOPE[chosen.area]
}

/**
 * Assign every thread to exactly one file section. Prefer a section with the
 * thread's original scope, but fall back to another scope for the same path
 * when staging/unstaging moved the diff (threads anchor by content, not scope).
 */
export function threadsForFileSections(
  sections: readonly Pick<ReviewFileSection, 'key' | 'path' | 'oldPath' | 'scope'>[],
  threads: readonly ReviewThread[],
): Map<string, ReviewThread[]> {
  const result = new Map<string, ReviewThread[]>()
  for (const section of sections) result.set(section.key, [])
  for (const thread of threads) {
    const matches = sections.filter((section) =>
      section.path === thread.filePath
      || (section.oldPath !== undefined && section.oldPath === thread.filePath))
    if (matches.length === 0) continue
    const target = matches.find((section) => section.scope === thread.scope) ?? matches[0]
    if (target === undefined) continue
    result.get(target.key)?.push(thread)
  }
  return result
}

/** Threads anchored in one file section (matching path and source scope). */
export function threadsForFileSection(
  threads: readonly ReviewThread[],
  section: Pick<ReviewFileSection, 'path' | 'oldPath' | 'scope'>,
): ReviewThread[] {
  return threads.filter((thread) =>
    thread.scope === section.scope
    && (thread.filePath === section.path
      || (section.oldPath !== undefined && thread.filePath === section.oldPath)))
}
