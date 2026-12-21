import { useEffect, useMemo, useState } from 'react'
import { gitDiff } from '@shared/client/api/git'
import type { GitStatus } from '@shared/client/types/git'
import type { ReviewScope, ReviewThread } from '@shared/client/types/review'
import { parseUnifiedDiff } from '@shared/workbench/files/parse-unified-diff'
import { matchReviewThreadToLines, parsedDiffLines } from './review-anchors'
import { scopeForThread } from './review-files'
import type { ReviewIdentity } from './review-store'

interface ThreadDiffGroup {
  path: string
  scope: ReviewScope
  threads: ReviewThread[]
}

interface CachedOutdated {
  signature: string
  ids: ReadonlySet<string>
}

const cache = new Map<string, CachedOutdated>()
const EMPTY_IDS: ReadonlySet<string> = new Set()

/** Clear cached anchor checks (used by tests and worktree resets). */
export function resetReviewOutdatedCacheForTests(): void {
  cache.clear()
}

function threadSignature(status: GitStatus | null, threads: readonly ReviewThread[]): string {
  const statusKey = status === null
    ? 'none'
    : [
        status.revision ?? status.headOid ?? '',
        ...status.conflicted.map((entry) => `c:${entry.path}`),
        ...status.staged.map((entry) => `s:${entry.path}`),
        ...status.unstaged.map((entry) => `u:${entry.path}`),
        ...status.untracked.map((entry) => `t:${entry.path}`),
      ].join('|')
  return `${statusKey}\n${threads.map((thread) =>
    `${thread.id}:${thread.filePath}:${thread.scope}:${thread.side}:${thread.line}:${thread.excerpt}`,
  ).join('\n')}`
}

function groupThreadsByDiff(
  status: GitStatus | null,
  threads: readonly ReviewThread[],
): ThreadDiffGroup[] {
  const groups = new Map<string, ThreadDiffGroup>()
  for (const thread of threads) {
    const scope = scopeForThread(status, thread)
    const key = `${scope}\u0000${thread.filePath}`
    const existing = groups.get(key)
    if (existing === undefined) {
      groups.set(key, { path: thread.filePath, scope, threads: [thread] })
    } else {
      existing.threads.push(thread)
    }
  }
  return [...groups.values()]
}

/**
 * Classify unresolved threads whose anchor no longer matches the current diff.
 * Runs in the background with bounded concurrency; failures keep the thread in
 * Open instead of wrongly marking it Outdated.
 */
export function useOutdatedReviewThreadIds(
  identity: ReviewIdentity,
  threads: readonly ReviewThread[],
  status: GitStatus | null,
): ReadonlySet<string> {
  const unresolved = useMemo(
    () => threads.filter((thread) => thread.resolvedAt === undefined),
    [threads],
  )
  const signature = useMemo(
    () => threadSignature(status, unresolved),
    [status, unresolved],
  )
  const cacheKey = `${identity.hostId}\u0000${identity.worktreeId}`
  const [resolved, setResolved] = useState<CachedOutdated | null>(() => {
    const hit = cache.get(cacheKey)
    return hit !== undefined && hit.signature === signature ? hit : null
  })

  useEffect(() => {
    if (unresolved.length === 0) {
      setResolved({ signature, ids: EMPTY_IDS })
      return
    }
    const hit = cache.get(cacheKey)
    if (hit !== undefined && hit.signature === signature) {
      setResolved(hit)
      return
    }

    let cancelled = false
    const controller = new AbortController()
    const groups = groupThreadsByDiff(status, unresolved)
    const ids = new Set<string>()
    let cursor = 0

    async function worker(): Promise<void> {
      while (!cancelled) {
        const group = groups[cursor]
        cursor += 1
        if (group === undefined) return
        try {
          const diff = await gitDiff(
            identity.hostId,
            identity.worktreeId,
            group.path,
            group.scope,
            controller.signal,
          )
          if (cancelled) return
          // Truncated/binary diffs cannot prove an anchor is gone; keep it Open.
          if (diff.truncated || diff.binary === true) continue
          const lines = parsedDiffLines(parseUnifiedDiff(diff.patch))
          for (const thread of group.threads) {
            if (matchReviewThreadToLines(thread, lines).line === null) ids.add(thread.id)
          }
        } catch {
          // Unknown anchor state must never hide a thread; keep it in Open.
        }
      }
    }

    void Promise.all([
      worker(),
      worker(),
      worker(),
    ]).then(() => {
      if (cancelled) return
      const next: CachedOutdated = { signature, ids: new Set(ids) }
      cache.set(cacheKey, next)
      setResolved(next)
    }).catch(() => undefined)

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [cacheKey, identity.hostId, identity.worktreeId, signature, status, unresolved])

  if (unresolved.length === 0) return EMPTY_IDS
  if (resolved === null || resolved.signature !== signature) return EMPTY_IDS
  return resolved.ids
}
