import { describe, expect, it } from 'vitest'
import type { GitStatus } from '@shared/client/types/git'
import type { ReviewThread } from '@shared/client/types/review'
import { reviewFileSections, scopeForThread, threadsForFileSection, threadsForFileSections } from './review-files'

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

  it('falls back to another scope for the same path when staging moved the diff', () => {
    const threads = [
      thread({ id: 't1', filePath: 'src/a.ts', scope: 'staged' }),
      thread({ id: 't2', filePath: 'src/shared.ts', scope: 'unstaged' }),
    ]
    const sections = reviewFileSections(
      { ...status, staged: [], unstaged: [
        { path: 'src/a.ts', code: ' M', area: 'unstaged', status: 'modified' },
        { path: 'src/shared.ts', code: ' M', area: 'unstaged', status: 'modified' },
      ] },
      threads,
    )
    const assigned = threadsForFileSections(sections, threads)
    const a = sections.find((section) => section.path === 'src/a.ts')
    const shared = sections.find((section) => section.path === 'src/shared.ts')
    if (!a || !shared) throw new Error('missing sections')
    expect(assigned.get(a.key)?.map((entry) => entry.id)).toEqual(['t1'])
    expect(assigned.get(shared.key)?.map((entry) => entry.id)).toEqual(['t2'])
  })

  it('resolves the current diff scope after a file moves between staged and unstaged', () => {
    const first = thread({ id: 't1', filePath: 'src/a.ts', scope: 'unstaged' })
    expect(scopeForThread(status, first)).toBe('unstaged')
    expect(scopeForThread({ ...status, unstaged: [], staged: [status.staged[0]!] }, first)).toBe('staged')
    expect(scopeForThread(status, thread({ id: 't2', filePath: 'src/gone.ts', scope: 'untracked' }))).toBe('untracked')
  })

  it('handles a missing status snapshot', () => {
    const sections = reviewFileSections(null, [thread({ id: 't1', filePath: 'src/x.ts', scope: 'conflict' })])
    expect(sections).toEqual([
      { key: `conflict\u0000src/x.ts`, path: 'src/x.ts', scope: 'conflict' },
    ])
  })
})
