import type { ReviewComment, ReviewThread } from '@shared/client/types/review'

export type ReviewThreadState = 'pending' | 'sent' | 'resolved'

export interface PendingReviewBatch {
  threadIds: string[]
  commentIds: string[]
  threads: ReviewThread[]
}

export interface ReviewCounts {
  pendingComments: number
  pendingThreads: number
  sentThreads: number
  resolvedThreads: number
  openThreads: number
  filesWithPending: number
  filesWithOpen: number
}

/** Unsent comments in an unresolved thread. */
export function pendingReviewComments(thread: ReviewThread): ReviewComment[] {
  if (thread.resolvedAt !== undefined) return []
  return thread.comments.filter((comment) => comment.sentAt === undefined)
}

export function threadHasPending(thread: ReviewThread): boolean {
  return pendingReviewComments(thread).length > 0
}

export function threadState(thread: ReviewThread): ReviewThreadState {
  if (thread.resolvedAt !== undefined) return 'resolved'
  return threadHasPending(thread) ? 'pending' : 'sent'
}

export function reviewCounts(threads: readonly ReviewThread[]): ReviewCounts {
  let pendingComments = 0
  let pendingThreads = 0
  let sentThreads = 0
  let resolvedThreads = 0
  const pendingFiles = new Set<string>()
  const openFiles = new Set<string>()
  for (const thread of threads) {
    if (thread.resolvedAt !== undefined) {
      resolvedThreads += 1
      continue
    }
    openFiles.add(thread.filePath)
    const pending = pendingReviewComments(thread)
    if (pending.length > 0) {
      pendingComments += pending.length
      pendingThreads += 1
      pendingFiles.add(thread.filePath)
    } else {
      sentThreads += 1
    }
  }
  return {
    pendingComments,
    pendingThreads,
    sentThreads,
    resolvedThreads,
    openThreads: pendingThreads + sentThreads,
    filesWithPending: pendingFiles.size,
    filesWithOpen: openFiles.size,
  }
}

/** Collect every pending comment in one batch. */
export function collectPendingReview(threads: readonly ReviewThread[]): PendingReviewBatch {
  const threadIds: string[] = []
  const commentIds: string[] = []
  const selected: ReviewThread[] = []
  for (const thread of threads) {
    const pending = pendingReviewComments(thread)
    if (pending.length === 0) continue
    threadIds.push(thread.id)
    selected.push(thread)
    for (const comment of pending) commentIds.push(comment.id)
  }
  return { threadIds, commentIds, threads: selected }
}

export interface ReviewSentInfo {
  sentAt: number
  sessionId?: string
  label?: string
}

/** The most recent delivery recorded on a thread. */
export function latestThreadSent(thread: ReviewThread): ReviewSentInfo | null {
  let latest: ReviewSentInfo | null = null
  for (const comment of thread.comments) {
    if (comment.sentAt === undefined) continue
    if (latest === null || comment.sentAt >= latest.sentAt) {
      latest = {
        sentAt: comment.sentAt,
        ...(comment.sentToSessionId !== undefined ? { sessionId: comment.sentToSessionId } : {}),
        ...(comment.sentToLabel !== undefined ? { label: comment.sentToLabel } : {}),
      }
    }
  }
  return latest
}
