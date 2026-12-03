import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import { RepoDetail } from './RepoDetail'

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

describe('RepoDetail', () => {
  it('renders the branch, repo, host, and availability', () => {
    const html = renderToStaticMarkup(createElement(RepoDetail, { host, repo }))
    expect(html).toContain('main')
    expect(html).toContain('atlas-console')
    expect(html).toContain('dev-wsl')
    expect(html).toContain('/home/olive/atlas-console')
    expect(html).toContain('Available')
    expect(html).not.toContain('Repository unavailable')
  })

  it('shows the host problem for an unavailable repository', () => {
    const html = renderToStaticMarkup(createElement(RepoDetail, {
      host,
      repo: { ...repo, available: false, problem: 'repository path is missing' },
    }))
    expect(html).toContain('Repository unavailable')
    expect(html).toContain('repository path is missing')
    expect(html).toContain('Unavailable')
  })
})
