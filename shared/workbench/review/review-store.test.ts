import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewFileView, ReviewThread } from '@shared/client/types/review'

const api = vi.hoisted(() => ({
  listReview: vi.fn(),
  createReviewThread: vi.fn(),
  addReviewComment: vi.fn(),
  updateReviewComment: vi.fn(),
  deleteReviewThread: vi.fn(),
  setReviewThreadResolved: vi.fn(),
  markReviewCommentsSent: vi.fn(),
  setReviewFileViewed: vi.fn(),
}))

vi.mock('@shared/client/api/review', () => api)

import {
  addReviewComment,
  createReviewThread,
  deleteReviewThread,
  ensureReviewLoaded,
  getReviewSnapshot,
  markReviewCommentsSent,
  refreshReviewNotes,
  resetReviewStoreForTests,
  resolveReviewThread,
  setReviewFileViewed,
  subscribeReview,
  updateReviewComment,
} from './review-store'

const identity = { hostId: 'hst_1', worktreeId: 'wt_1' }

function thread(id: string, body = 'note'): ReviewThread {
  return {
    id,
    worktreeId: 'wt_1',
    filePath: 'src/a.ts',
    side: 'new',
    line: 4,
    excerpt: 'const a = 1',
    scope: 'unstaged',
    createdAt: 1,
    updatedAt: 1,
    comments: [{ id: `${id}_c1`, body, createdAt: 1, updatedAt: 1 }],
  }
}

describe('review store', () => {
  beforeEach(() => {
    resetReviewStoreForTests()
    for (const fn of Object.values(api)) fn.mockReset()
  })

  it('loads once, shares the in-flight request and notifies subscribers', async () => {
    let resolveList: (value: { threads: ReviewThread[]; views: ReviewFileView[] }) => void = () => undefined
    api.listReview.mockImplementation(() => new Promise((resolve) => { resolveList = resolve }))
    const listener = vi.fn()
    const unsubscribe = subscribeReview(identity, listener)
    expect(getReviewSnapshot(identity).loaded).toBe(false)

    const first = ensureReviewLoaded(identity)
    const second = ensureReviewLoaded(identity)
    expect(first).toBe(second)
    expect(getReviewSnapshot(identity).loading).toBe(true)
    resolveList({ threads: [thread('t1')], views: [{ filePath: 'src/a.ts', diffHash: 'h1', viewedAt: 5 }] })
    await first

    expect(api.listReview).toHaveBeenCalledTimes(1)
    expect(getReviewSnapshot(identity)).toMatchObject({
      loaded: true,
      loading: false,
      threads: [{ id: 't1' }],
      views: [{ filePath: 'src/a.ts' }],
    })
    expect(listener).toHaveBeenCalled()
    await ensureReviewLoaded(identity)
    expect(api.listReview).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('force-refreshes after an error', async () => {
    api.listReview.mockRejectedValueOnce(new Error('boom'))
    await expect(ensureReviewLoaded(identity)).rejects.toThrow('boom')
    expect(getReviewSnapshot(identity)).toMatchObject({ loaded: false, error: 'boom', loading: false })

    api.listReview.mockResolvedValueOnce({ threads: [], views: [] })
    await refreshReviewNotes(identity)
    expect(getReviewSnapshot(identity)).toMatchObject({ loaded: true, error: null })
    expect(api.listReview).toHaveBeenCalledTimes(2)
  })

  it('replaces threads after create, comment, edit, resolve and delete', async () => {
    api.listReview.mockResolvedValue({ threads: [], views: [] })
    await ensureReviewLoaded(identity)

    const created = thread('t1')
    api.createReviewThread.mockResolvedValue(created)
    await createReviewThread(identity, {
      filePath: 'src/a.ts', side: 'new', line: 4, excerpt: 'const a = 1', scope: 'unstaged', body: 'note',
    })
    expect(getReviewSnapshot(identity).threads.map((entry) => entry.id)).toEqual(['t1'])

    const replied = {
      ...created,
      comments: [...created.comments, { id: 't1_c2', body: 'reply', createdAt: 2, updatedAt: 2 }],
    }
    api.addReviewComment.mockResolvedValue(replied)
    await addReviewComment(identity, 't1', 'reply')
    expect(getReviewSnapshot(identity).threads[0]?.comments).toHaveLength(2)

    const edited = {
      ...replied,
      comments: [
        { ...replied.comments[0]!, body: 'edited' },
        replied.comments[1]!,
      ],
    }
    api.updateReviewComment.mockResolvedValue(edited)
    await updateReviewComment(identity, 't1', 't1_c1', 'edited')
    expect(getReviewSnapshot(identity).threads[0]?.comments[0]?.body).toBe('edited')

    const resolved = { ...edited, resolvedAt: 10 }
    api.setReviewThreadResolved.mockResolvedValue(resolved)
    await resolveReviewThread(identity, 't1', true)
    expect(getReviewSnapshot(identity).threads[0]?.resolvedAt).toBe(10)

    api.deleteReviewThread.mockResolvedValue(undefined)
    await deleteReviewThread(identity, 't1')
    expect(getReviewSnapshot(identity).threads).toEqual([])
  })

  it('updates threads after delivery and views after toggling', async () => {
    api.listReview.mockResolvedValue({ threads: [thread('t1')], views: [] })
    await ensureReviewLoaded(identity)

    const sent = {
      ...thread('t1'),
      comments: [{ id: 't1_c1', body: 'note', createdAt: 1, updatedAt: 1, sentAt: 8, sentToSessionId: 'ses_1', sentToLabel: 'Claude Code' }],
    }
    api.markReviewCommentsSent.mockResolvedValue([sent])
    await markReviewCommentsSent(identity, ['t1_c1'], 'ses_1', 'Claude Code')
    expect(getReviewSnapshot(identity).threads[0]?.comments[0]?.sentAt).toBe(8)
    expect(api.markReviewCommentsSent).toHaveBeenCalledWith('hst_1', 'wt_1', ['t1_c1'], 'ses_1', 'Claude Code')

    api.setReviewFileViewed.mockResolvedValue([{ filePath: 'src/a.ts', diffHash: 'h2', viewedAt: 9 }])
    await setReviewFileViewed(identity, 'src/a.ts', 'h2', true)
    expect(getReviewSnapshot(identity).views).toEqual([{ filePath: 'src/a.ts', diffHash: 'h2', viewedAt: 9 }])
  })
})
