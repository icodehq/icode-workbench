import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { InspectorPane } from './InspectorPane'

const host: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/src/atlas',
  name: 'atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_1',
  repoId: 'repo_1',
  kind: 'managed',
  path: '/src/atlas-feature',
  branch: 'feature/x',
  baseRef: 'main',
  baseOid: 'abcdef1234567890',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const session: Session = {
  id: 'ses_1',
  worktreeId: 'wt_1',
  title: 'Fix auth flow',
  harness: 'claude',
  providerId: 'prv_1',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:05:00Z',
  activity: {
    state: 'waiting',
    toolName: 'Bash',
    unread: true,
    outcome: null,
    since: Date.now() - 120_000,
    source: 'hook',
    prompt: null,
    message: null,
    attentionKind: 'permission',
    subagents: [],
  },
}

const providers: Provider[] = [{
  id: 'prv_1',
  harness: 'claude',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/anthropic',
  model: 'deepseek-v4-flash[1m]',
  authStyle: 'auth_token',
  hasKey: true,
}]

const noop = () => {}

describe('InspectorPane', () => {
  it('shows an empty state with nothing selected', () => {
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: null,
      providers,
      mode: 'context',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))
    expect(html).toContain('Nothing selected')
  })

  it('shows session activity, provider, and worktree context', () => {
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: { kind: 'session', host, repo, worktree, session },
      providers,
      mode: 'context',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))

    expect(html).toContain('Fix auth flow')
    expect(html).toContain('Needs permission')
    expect(html).toContain('DeepSeek · deepseek-v4-flash[1m]')
    expect(html).toContain('feature/x')
    expect(html).toContain('/src/atlas-feature')
  })

  it('shows worktree details', () => {
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: { kind: 'worktree', host, repo, worktree },
      providers,
      mode: 'context',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))

    expect(html).toContain('Worktree')
    expect(html).toContain('feature/x')
    expect(html).toContain('abcdef123456')
  })

  it('shows a session status strip above the review tabs', () => {
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: { kind: 'session', host, repo, worktree, session },
      providers,
      mode: 'changes',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))

    expect(html).toContain('Session is running.')
    expect(html).toContain('Stop')
    expect(html).not.toContain('>Resume<')
  })

  it('offers Resume in the strip for a resumable ended session', () => {
    const ended: Session = {
      ...session,
      state: 'unavailable',
      error: { code: 'host_restarted', message: 'host restarted' },
      resumeAvailable: true,
      activity: undefined,
    }
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: { kind: 'session', host, repo, worktree, session: ended },
      providers,
      mode: 'changes',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))

    expect(html).toContain('Host restarted')
    expect(html).toContain('Resume')
    expect(html).toContain('Restart fresh')
    expect(html).toContain('atlas / feature/x')
  })
})
