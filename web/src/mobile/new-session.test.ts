import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree, WorktreeState } from '@shared/client/types/worktree'
import { optionKey, sortWorktreeOptions, worktreeLabel, type WorktreeOption } from './new-session'

function host(id: string): Host {
  return { id, name: id, online: true } as Host
}

function repo(id: string): Repo {
  return { id, name: id, path: `/repos/${id}`, available: true } as Repo
}

function worktree(
  id: string,
  input: { branch?: string; path?: string; state?: WorktreeState; updatedAt?: string },
): Worktree {
  return {
    id,
    repoId: 'repo-1',
    kind: 'managed',
    path: input.path ?? `/wt/${id}`,
    branch: input.branch ?? id,
    state: input.state ?? 'ready',
    updatedAt: input.updatedAt ?? '2026-01-01T00:00:00.000Z',
  } as Worktree
}

function option(
  hostId: string,
  worktreeId: string,
  input: Parameters<typeof worktree>[1],
): WorktreeOption {
  return { host: host(hostId), repo: repo('repo-1'), worktree: worktree(worktreeId, input) }
}

describe('worktree options', () => {
  it('keys options by host and worktree', () => {
    expect(optionKey(option('host-1', 'wt-1', {}))).toBe('host-1:wt-1')
    expect(optionKey(option('host-2', 'wt-1', {}))).toBe('host-2:wt-1')
  })

  it('labels by branch and falls back to the folder name', () => {
    expect(worktreeLabel(option('h', 'wt-1', { branch: 'feat/mobile' }))).toBe('feat/mobile')
    expect(worktreeLabel(option('h', 'wt-1', { branch: '', path: '/home/me/project' }))).toBe('project')
    expect(worktreeLabel(option('h', 'wt-1', { branch: '', path: 'C:\\work\\repo' }))).toBe('repo')
  })

  it('puts ready worktrees first, then the most recently updated', () => {
    const sorted = sortWorktreeOptions([
      option('h', 'missing', { state: 'missing', updatedAt: '2026-03-01T00:00:00.000Z' }),
      option('h', 'older', { updatedAt: '2026-02-01T00:00:00.000Z' }),
      option('h', 'newer', { updatedAt: '2026-04-01T00:00:00.000Z' }),
      option('h', 'creating', { state: 'creating', updatedAt: '2026-05-01T00:00:00.000Z' }),
    ])
    expect(sorted.map((entry) => entry.worktree.id)).toEqual([
      'newer',
      'older',
      'creating',
      'missing',
    ])
  })
})
