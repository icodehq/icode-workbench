import { describe, expect, it } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import {
  collectPendingReview,
  latestThreadSent,
  pendingReviewComments,
  reviewCounts,
  threadState,
} from './review-state'

function thread(
  id: string,
  commentStates: Array<{ id: string; sentAt?: number; label?: string }>,
  resolvedAt?: number,
): ReviewThread {
  return {
    id,
    worktreeId: 'wt_1',
    filePath: id.startsWith('other') ? 'src/other.ts' : 'src/a.ts',
    side: 'new',
    line: 1,
    excerpt: 'x',
    scope: 'unstaged',
    resolvedAt,
    createdAt: 1,
    updatedAt: 1,
    comments: commentStates.map((entry) => ({
      id: entry.id,
      body: entry.id,
      createdAt: 1,
      updatedAt: 1,
      ...(entry.sentAt !== undefined ? { sentAt: entry.sentAt } : {}),
      ...(entry.label !== undefined ? { sentToLabel: entry.label, sentToSessionId: 'ses_1' } : {}),
    })),
  }
}

describe('review state', () => {
  it('derives pending, sent and resolved thread states', () => {
    const pending = thread('a', [{ id: 'c1' }])
    const sent = thread('b', [{ id: 'c2', sentAt: 5, label: 'Claude Code' }])
    const replied = thread('c', [{ id: 'c3', sentAt: 5 }, { id: 'c4' }])
    const resolved = thread('d', [{ id: 'c5', sentAt: 5 }], 9)
    expect(threadState(pending)).toBe('pending')
    expect(threadState(sent)).toBe('sent')
    expect(threadState(replied)).toBe('pending')
    expect(threadState(resolved)).toBe('resolved')
    expect(pendingReviewComments(resolved)).toEqual([])
    expect(pendingReviewComments(replied).map((comment) => comment.id)).toEqual(['c4'])
  })

  it('counts comments, files and open threads', () => {
    const counts = reviewCounts([
      thread('a', [{ id: 'c1' }, { id: 'c2' }]),
      thread('other', [{ id: 'c3', sentAt: 2 }]),
      thread('b', [{ id: 'c4', sentAt: 3 }, { id: 'c5' }]),
      thread('c', [{ id: 'c6', sentAt: 4 }], 8),
    ])
    expect(counts).toEqual({
      pendingComments: 3,
      pendingThreads: 2,
      sentThreads: 1,
      resolvedThreads: 1,
      openThreads: 3,
      filesWithPending: 1,
      filesWithOpen: 2,
    })
  })

  it('collects only pending comments for a batch', () => {
    const batch = collectPendingReview([
      thread('a', [{ id: 'c1' }, { id: 'c2', sentAt: 2 }, { id: 'c3' }]),
      thread('b', [{ id: 'c4', sentAt: 2 }]),
      thread('c', [{ id: 'c5' }], 9),
    ])
    expect(batch.threadIds).toEqual(['a'])
    expect(batch.commentIds).toEqual(['c1', 'c3'])
    expect(batch.threads.map((entry) => entry.id)).toEqual(['a'])
  })

  it('reports the most recent delivery target', () => {
    const repaid = thread('a', [
      { id: 'c1', sentAt: 5, label: 'Claude Code' },
      { id: 'c2', sentAt: 10, label: 'Codex' },
      { id: 'c3' },
    ])
    expect(latestThreadSent(repaid)).toEqual({
      sentAt: 10,
      sessionId: 'ses_1',
      label: 'Codex',
    })
  })
})
