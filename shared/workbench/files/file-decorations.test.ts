import { describe, expect, it } from 'vitest'
import { buildFileDecorations } from '@shared/workbench/files/file-decorations'

describe('buildFileDecorations', () => {
  it('prefers the worktree status and marks ancestor folders', () => {
    const decorations = buildFileDecorations({
      staged: [{ path: 'src/a.ts', code: 'M ', area: 'staged', status: 'modified' }],
      unstaged: [{ path: 'src/a.ts', code: ' M', area: 'unstaged', status: 'modified' }],
      untracked: [{ path: 'src/new.ts', code: '??', area: 'untracked', status: 'untracked' }],
      conflicted: [{ path: 'src/conflict.ts', code: 'UU', area: 'conflicted', status: 'unmerged' }],
      clean: false,
      ahead: 0,
      behind: 0,
      statusLength: 3,
    })

    expect(decorations.files.get('src/a.ts')).toMatchObject({ letter: 'M' })
    expect(decorations.files.get('src/new.ts')).toMatchObject({ letter: 'U' })
    expect(decorations.files.get('src/conflict.ts')).toMatchObject({ letter: '!' })
    expect(decorations.folders.has('src')).toBe(true)
  })

  it('returns empty decorations without a snapshot', () => {
    const decorations = buildFileDecorations(null)
    expect(decorations.files.size).toBe(0)
    expect(decorations.folders.size).toBe(0)
  })
})
