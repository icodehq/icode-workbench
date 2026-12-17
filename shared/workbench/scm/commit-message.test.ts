import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '@shared/client/types/git'
import { suggestCommitMessage } from './commit-message'

function entry(
  path: string,
  overrides: Partial<GitStatusEntry> = {},
): GitStatusEntry {
  return {
    path,
    code: ' M',
    area: 'staged',
    status: 'modified',
    ...overrides,
  }
}

describe('suggestCommitMessage', () => {
  it('shapes a single docs change as a conventional commit', () => {
    expect(suggestCommitMessage({
      entries: [entry('README.md', { additions: 3, deletions: 1 })],
    })).toBe('docs: update README')
  })

  it('uses feat for a new component in its folder scope', () => {
    expect(suggestCommitMessage({
      entries: [entry('src/components/Button.tsx', {
        area: 'untracked', code: '??', status: 'untracked', additions: 12,
      })],
    })).toBe('feat(components): add Button')
  })

  it('infers feat, fix, and refactor from code change shape', () => {
    expect(suggestCommitMessage({
      entries: [entry('src/workbench/scm/ChangesPanel.tsx', { additions: 40, deletions: 4 })],
    })).toBe('feat(scm): update ChangesPanel')
    expect(suggestCommitMessage({
      entries: [entry('server/internal/fsx/list.go', { additions: 1, deletions: 12 })],
    })).toBe('refactor(fsx): update list')
    expect(suggestCommitMessage({
      entries: [entry('server/internal/api/httpapi.go', { additions: 4, deletions: 4 })],
    })).toBe('fix(api): update httpapi')
  })

  it('lists renamed files and mixed docs files cleanly', () => {
    expect(suggestCommitMessage({
      entries: [entry('src/components/New.tsx', {
        status: 'renamed', oldPath: 'src/components/Old.tsx',
      })],
    })).toBe('refactor(components): rename Old to New')
    expect(suggestCommitMessage({
      entries: [
        entry('README.md', { additions: 2 }),
        entry('docs/guide.md', { additions: 5 }),
      ],
    })).toBe([
      'docs: update guide and README',
      '',
      '- update docs/guide.md (+5)',
      '- update README.md (+2)',
    ].join('\n'))
  })

  it('caps the subject and adds a file body for larger changes', () => {
    const entries = [
      entry('shared/workbench/files/FileTree.tsx', { additions: 4, deletions: 3 }),
      entry('shared/workbench/files/FileTree.test.ts', { additions: 4, deletions: 3 }),
      entry('shared/workbench/files/file-import.ts', { additions: 4, deletions: 3 }),
      entry('shared/workbench/files/file-import.test.ts', { additions: 4, deletions: 3 }),
      entry('shared/workbench/files/async-pool.ts', { additions: 4, deletions: 3 }),
    ]
    const message = suggestCommitMessage({ entries })
    expect(message).toBe([
      'fix(files): update 5 files',
      '',
      '- update shared/workbench/files/async-pool.ts (+4/−3)',
      '- update shared/workbench/files/file-import.test.ts (+4/−3)',
      '- update shared/workbench/files/file-import.ts (+4/−3)',
      '- update shared/workbench/files/FileTree.test.ts (+4/−3)',
      '- update shared/workbench/files/FileTree.tsx (+4/−3)',
    ].join('\n'))
  })

  it('shapes an existing draft instead of discarding it', () => {
    const entries = [
      entry('src/workbench/scm/ChangesPanel.tsx', { additions: 10, deletions: 2 }),
      entry('src/workbench/scm/ChangesPanel.test.ts', { additions: 4, deletions: 0 }),
    ]
    expect(suggestCommitMessage({ entries, draft: 'Update commit composer.' }))
      .toBe([
        'feat(scm): update commit composer',
        '',
        '- update src/workbench/scm/ChangesPanel.test.ts (+4)',
        '- update src/workbench/scm/ChangesPanel.tsx (+10/−2)',
      ].join('\n'))
    expect(suggestCommitMessage({
      entries: [entry('README.md')],
      draft: 'docs: keep this wording',
    })).toBe('docs: keep this wording')
    expect(suggestCommitMessage({
      entries,
      draft: 'fix(scm): keep this wording\n\nExisting body.',
    })).toBe('fix(scm): keep this wording\n\nExisting body.')
  })

  it('returns the draft alone when there is nothing to describe', () => {
    expect(suggestCommitMessage({ entries: [], draft: '  hand written  ' })).toBe('hand written')
    expect(suggestCommitMessage({ entries: [] })).toBe('')
  })
})
