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
    if (!seen.has(key)) threadOnly.set(key, thread)
  }
  for (const thread of [...threadOnly.values()].sort((left, right) =>
    left.filePath.localeCompare(right.filePath) || left.scope.localeCompare(right.scope))) {
    push(thread.filePath, thread.scope, { oldPath: thread.oldPath })
  }

  return sections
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
