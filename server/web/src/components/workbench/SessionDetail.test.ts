import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import type { Session } from '../../types/session'
import { SessionDetail } from './SessionDetail'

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

const session: Session = {
  id: 'ses_1',
  worktreeId: worktree.id,
  title: 'Fix sidebar overflow',
  harness: 'claude',
  providerId: 'prov_1',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function render(value: Session): string {
  return renderToStaticMarkup(createElement(SessionDetail, { host, repo, worktree, session: value }))
}

describe('SessionDetail', () => {
  it('renders a running session and its lifecycle fields', () => {
    const html = render(session)
    expect(html).toContain('Fix sidebar overflow')
    expect(html).toContain('atlas-console')
    expect(html).toContain('dev-wsl')
    expect(html).toContain('claude')
    expect(html).toContain('prov_1')
    expect(html).toContain('Running')
    expect(html).toContain('—')
    expect(html).toContain('Yes')
  })

  it('shows a stopped session exit code', () => {
    const html = render({ ...session, state: 'exited', exitCode: 0 })
    expect(html).toContain('Stopped')
    expect(html).toContain('0')
  })

  it('shows the error for a failed session', () => {
    const html = render({
      ...session,
      state: 'failed',
      exitCode: 2,
      error: { code: 'launch_failed', message: 'process exited before startup' },
    })
    expect(html).toContain('Failed')
    expect(html).toContain('launch_failed')
    expect(html).toContain('process exited before startup')
    expect(html).toContain('2')
  })

  it('warns when a session is unavailable', () => {
    const html = render({ ...session, state: 'unavailable' })
    expect(html).toContain('Unavailable')
    expect(html).toContain('Session unavailable')
  })

  it('falls back to a generic title', () => {
    const html = render({ ...session, title: '' })
    expect(html).toContain('Session')
  })
})
