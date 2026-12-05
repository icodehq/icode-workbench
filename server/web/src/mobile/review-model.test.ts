import { describe, expect, it } from 'vitest'
import type { GitStatus, GitStatusEntry } from '../types/git'
import {
  changeGroups,
  commitAge,
  pathParts,
  scopeForArea,
  statusLetter,
  statusTone,
  totalChangeCount,
  uniqueChangedFiles,
} from './review-model'

function entry(overrides: Partial<GitStatusEntry> = {}): GitStatusEntry {
  return {
    path: 'src/app.ts',
    code: ' M',
    area: 'unstaged',
    status: 'modified',
    ...overrides,
  }
}

function status(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    branch: 'master',
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
    clean: true,
    statusLength: 0,
    ...overrides,
  }
}

describe('review model', () => {
  it('maps status areas to diff scopes', () => {
    expect(scopeForArea('conflicted')).toBe('conflict')
    expect(scopeForArea('unstaged')).toBe('unstaged')
  })

  it('uses the familiar status letters and tones', () => {
    expect(statusLetter(entry({ status: 'modified' }))).toBe('M')
    expect(statusLetter(entry({ status: 'untracked' }))).toBe('U')
    expect(statusLetter(entry({ status: 'deleted' }))).toBe('D')
    expect(statusTone(entry({ status: 'deleted' }))).toBe('danger')
    expect(statusTone(entry({ status: 'untracked' }))).toBe('success')
  })

  it('groups conflicts, staged, working changes and untracked in order', () => {
    const groups = changeGroups(status({
      conflicted: [entry({ path: 'a', area: 'conflicted', status: 'unmerged' })],
      staged: [entry({ path: 'b', area: 'staged', status: 'added' })],
      unstaged: [entry({ path: 'c', area: 'unstaged' })],
      untracked: [entry({ path: 'd', area: 'untracked', status: 'untracked' })],
    }))
    expect(groups.map((group) => group.area)).toEqual([
      'conflicted', 'staged', 'unstaged', 'untracked',
    ])
    expect(totalChangeCount(status({ unstaged: [entry(), entry({ path: 'x' })] }))).toBe(2)
  })

  it('shows one row per changed path, preferring the working tree', () => {
    const files = uniqueChangedFiles(status({
      staged: [entry({ path: 'README.md', area: 'staged' })],
      unstaged: [entry({ path: 'README.md', area: 'unstaged', additions: 4 })],
      untracked: [entry({ path: 'demo.ts', area: 'untracked', status: 'untracked' })],
    }))
    expect(files.map((file) => file.path).sort()).toEqual(['README.md', 'demo.ts'])
    expect(files.find((file) => file.path === 'README.md')!.area).toBe('unstaged')
  })

  it('splits paths for list rows', () => {
    expect(pathParts('server/web/src/App.tsx')).toEqual({
      name: 'App.tsx',
      directory: 'server/web/src',
    })
    expect(pathParts('README.md')).toEqual({ name: 'README.md', directory: '' })
  })

  it('formats commit ages from Unix seconds', () => {
    const now = Date.UTC(2026, 11, 5, 12, 0, 0)
    expect(commitAge(now / 1000 - 30, now)).toBe('just now')
    expect(commitAge(now / 1000 - 7200, now)).toBe('2h ago')
  })
})
