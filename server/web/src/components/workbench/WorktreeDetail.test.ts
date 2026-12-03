import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import { WorktreeDetail } from './WorktreeDetail'

const host: Host = {
  id: 'host_1',
  name: 'dev-wsl',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: 'dev',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/home/olive/atlas-console',
  name: 'atlas-console',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_1',
  repoId: repo.id,
  kind: 'primary',
  path: '/home/olive/atlas-console',
  branch: 'main',
  baseRef: 'main',
  baseOid: 'abc123',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

describe('WorktreeDetail', () => {
  it('renders a primary ready worktree', () => {
    const html = renderToStaticMarkup(createElement(WorktreeDetail, { host, repo, worktree }))
    expect(html).toContain('main')
    expect(html).toContain('atlas-console')
    expect(html).toContain('dev-wsl')
    expect(html).toContain('/home/olive/atlas-console')
    expect(html).toContain('Primary checkout')
    expect(html).toContain('Ready')
    expect(html).toContain('No')
    expect(html).not.toContain('worktree is not ready')
  })

  it('surfaces a missing managed worktree and its detail', () => {
    const html = renderToStaticMarkup(createElement(WorktreeDetail, {
      host,
      repo,
      worktree: {
        ...worktree,
        id: 'wt_missing',
        kind: 'managed',
        branch: 'feature/search',
        path: '/home/olive/atlas-worktrees/feature-search',
        state: 'missing',
        stateDetail: 'checkout path is gone',
        locked: true,
      },
    }))
    expect(html).toContain('feature/search')
    expect(html).toContain('Managed worktree')
    expect(html).toContain('Missing')
    expect(html).toContain('checkout path is gone')
    expect(html).toContain('Missing worktree')
    expect(html).toContain('Yes')
  })

  it('falls back to the path basename for a detached worktree', () => {
    const html = renderToStaticMarkup(createElement(WorktreeDetail, {
      host,
      repo,
      worktree: {
        ...worktree,
        branch: '',
        path: '/home/olive/detached-checkout',
      },
    }))
    expect(html).toContain('detached-checkout')
    expect(html).toContain('Detached')
  })
})
