import { describe, expect, it } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { formatReviewPrompt } from './review-prompt'

function thread(overrides: Partial<ReviewThread> & { id: string; comments: ReviewThread['comments'] }): ReviewThread {
  return {
    worktreeId: 'wt_1',
    filePath: 'src/a.ts',
    side: 'new',
    line: 1,
    excerpt: '',
    scope: 'unstaged',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('formatReviewPrompt', () => {
  it('groups only pending comments by file and line with a summary', () => {
    const threads: ReviewThread[] = [
      thread({
        id: 't2',
        filePath: 'src/z.ts',
        line: 20,
        excerpt: 'const z = 1',
        comments: [
          { id: 'c1', body: 'Rename this', createdAt: 1, updatedAt: 1 },
          { id: 'c2', body: 'already sent', createdAt: 2, updatedAt: 2, sentAt: 2, sentToLabel: 'Claude Code' },
          { id: 'c3', body: 'And add a test', createdAt: 3, updatedAt: 3 },
        ],
      }),
      thread({
        id: 't1',
        filePath: 'src/a.ts',
        line: 5,
        side: 'old',
        excerpt: 'old "line"',
        comments: [{ id: 'c4', body: 'Keep the \\n behavior', createdAt: 1, updatedAt: 1 }],
      }),
      thread({
        id: 't3',
        filePath: 'src/b.ts',
        line: 9,
        comments: [{ id: 'c5', body: 'resolved', createdAt: 1, updatedAt: 1, sentAt: 1 }],
        resolvedAt: 20,
      }),
    ]

    const prompt = formatReviewPrompt({ threads, summary: '  Tighten error handling.  ' })
    expect(prompt).toBe([
      'Review the current changes in this worktree and address these notes.',
      '',
      'Summary: Tighten error handling.',
      '',
      'File: src/a.ts',
      'Line: 5 (removed line)',
      'Excerpt: old "line"',
      'User comment: "Keep the \\\\n behavior"',
      '',
      'File: src/z.ts',
      'Line: 20',
      'Excerpt: const z = 1',
      'User comment: "Rename this"',
      'User comment: "And add a test"',
    ].join('\n'))
    expect(prompt).not.toContain('already sent')
    expect(prompt).not.toContain('resolved')
  })

  it('returns an empty prompt when nothing is pending', () => {
    expect(formatReviewPrompt({
      threads: [thread({
        id: 't1',
        comments: [{ id: 'c1', body: 'sent', createdAt: 1, updatedAt: 1, sentAt: 2 }],
      })],
    })).toBe('')
  })

  it('escapes quotes, backslashes and newlines in comments', () => {
    const prompt = formatReviewPrompt({
      threads: [thread({
        id: 't1',
        line: 3,
        comments: [{ id: 'c1', body: 'say "hi"\nnext\\path\r\nend', createdAt: 1, updatedAt: 1 }],
      })],
    })
    expect(prompt).toContain('User comment: "say \\"hi\\"\\nnext\\\\path\\r\\nend"')
  })
})
