import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { InspectorPane, type InspectorMode } from '@shared/workbench/InspectorPane'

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

  it('shows repository details with the current default branch', () => {
    const html = renderToStaticMarkup(createElement(InspectorPane, {
      selection: { kind: 'repo', host, repo: { ...repo, defaultBranch: 'feature' } },
      providers,
      mode: 'context',
      onModeChange: noop,
      onOpenFile: noop,
      onClose: noop,
    }))

    expect(html).toContain('Repository')
    expect(html).toContain('atlas')
    expect(html).toContain('feature')
    expect(html).toContain('/src/atlas')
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

  it('moves the inspector tabs with arrow keys and marks the active pane', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    function Harness() {
      const [mode, setMode] = useState<InspectorMode>('changes')
      return createElement(InspectorPane, {
        selection: null,
        providers,
        mode,
        onModeChange: setMode,
        onOpenFile: noop,
        onClose: noop,
      })
    }
    await act(async () => { root.render(createElement(Harness)) })
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]')]
    expect(tabs.map((tab) => tab.getAttribute('data-inspector-tab'))).toEqual(['changes', 'files', 'history'])
    expect(tabs[0]?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(container.querySelector('[data-inspector-tab="files"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      container.querySelector('[data-inspector-tab="files"]')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    expect(container.querySelector('[data-inspector-tab="history"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.inspector-pane[data-active="true"]')).not.toBeNull()
    await act(async () => { root.unmount() })
    container.remove()
  })

  it('keeps session controls out of the changes panel and drops the Review tab', () => {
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

    expect(html).toContain('Changes')
    expect(html).toContain('Files')
    expect(html).toContain('History')
    expect(html).not.toContain('data-inspector-tab="review"')
    expect(html).not.toContain('Session stopped.')
    expect(html).not.toContain('Host restarted')
    expect(html).not.toContain('Restart fresh')
    expect(html).not.toContain('>Resume<')
  })
})
