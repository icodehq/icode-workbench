import { describe, expect, it } from 'vitest'
import type { GitStatus } from '@shared/client/types/git'
import type { ReviewThread } from '@shared/client/types/review'
import { reviewFileSections, threadsForFileSection } from './review-files'

const status: GitStatus = {
  branch: 'feature/x',
  ahead: 0,
  behind: 0,
  clean: false,
  statusLength: 3,
  conflicted: [],
  staged: [
    { path: 'src/a.ts', code: 'M ', area: 'staged', status: 'modified' },
    { path: 'src/shared.ts', code: 'M ', area: 'staged', status: 'modified' },
  ],
  unstaged: [
    { path: 'src/a.ts', code: ' M', area: 'unstaged', status: 'modified' },
  ],
  untracked: [
    { path: 'src/new.ts', code: '??', area: 'untracked', status: 'untracked' },
  ],
}

function thread(overrides: Partial<ReviewThread> & { id: string }): ReviewThread {
  return {
    worktreeId: 'wt_1',
    filePath: 'src/old-thread.ts',
    side: 'new',
    line: 1,
    excerpt: 'x',
    scope: 'unstaged',
    comments: [{ id: `${overrides.id}_c`, body: 'note', createdAt: 1, updatedAt: 1 }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('review file sections', () => {
  it('keeps staged and unstaged halves of the same path as separate sections', () => {
    const sections = reviewFileSections(status, [])
    expect(sections.map((section) => `${section.scope}:${section.path}`)).toEqual([
      'staged:src/a.ts',
      'staged:src/shared.ts',
      'unstaged:src/a.ts',
      'untracked:src/new.ts',
    ])
    expect(sections[0]?.status).toBe('modified')
  })

  it('adds thread-only files and matches threads by path and scope', () => {
    const threads = [
      thread({ id: 't1', filePath: 'src/a.ts', scope: 'unstaged' }),
      thread({ id: 't2', filePath: 'src/a.ts', scope: 'staged' }),
      thread({ id: 't3', filePath: 'src/gone.ts', scope: 'staged', oldPath: 'src/gone-old.ts' }),
      thread({ id: 't4', filePath: 'src/resolved-gone.ts', scope: 'staged', resolvedAt: 10 }),
    ]
    const sections = reviewFileSections(status, threads)
    expect(sections.map((section) => `${section.scope}:${section.path}`)).toContain('staged:src/gone.ts')
    expect(sections.some((section) => section.path === 'src/resolved-gone.ts')).toBe(false)
    const stagedA = sections.find((section) => section.path === 'src/a.ts' && section.scope === 'staged')
    const unstagedA = sections.find((section) => section.path === 'src/a.ts' && section.scope === 'unstaged')
    if (!stagedA || !unstagedA) throw new Error('missing sections')
    expect(threadsForFileSection(threads, stagedA).map((entry) => entry.id)).toEqual(['t2'])
    expect(threadsForFileSection(threads, unstagedA).map((entry) => entry.id)).toEqual(['t1'])
    expect(threadsForFileSection(threads, sections.find((section) => section.path === 'src/gone.ts')!))
      .toHaveLength(1)
  })

  it('handles a missing status snapshot', () => {
    const sections = reviewFileSections(null, [thread({ id: 't1', filePath: 'src/x.ts', scope: 'conflict' })])
    expect(sections).toEqual([
      { key: `conflict\u0000src/x.ts`, path: 'src/x.ts', scope: 'conflict' },
    ])
  })
})
