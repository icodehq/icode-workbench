import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SessionState } from '../../types/session'
import { WorkspaceSurface } from './WorkspaceSurface'
import type { WorkspaceTab, WorkspaceTabsState } from './workspace-tabs'

vi.mock('./terminal/TerminalPane', () => ({
  TerminalPane: () => null,
}))

const worktreeKey = 'worktree:hst_1:repo_1:wt_main'

function tab(id: string, title: string, state: SessionState = 'live'): WorkspaceTab {
  return {
    key: `session:hst_1:repo_1:wt_main:${id}`,
    hostId: 'hst_1',
    repoId: 'repo_1',
    worktreeId: 'wt_main',
    sessionId: id,
    title,
    state,
  }
}

function stateWith(tabs: WorkspaceTab[], activeTabKey: string | null): WorkspaceTabsState {
  return {
    activeWorktreeKey: worktreeKey,
    worktrees: {
      [worktreeKey]: {
        key: worktreeKey,
        hostId: 'hst_1',
        repoId: 'repo_1',
        worktreeId: 'wt_main',
        tabs,
        activeTabKey,
      },
    },
  }
}

function render(state: WorkspaceTabsState, visible = true): string {
  return renderToStaticMarkup(createElement(WorkspaceSurface, {
    state,
    visible,
    onActivateTab: () => {},
    onCloseTab: () => {},
    onTabState: () => {},
  }))
}

describe('WorkspaceSurface', () => {
  it('shows the no-workspace empty state', () => {
    const html = render({ activeWorktreeKey: null, worktrees: {} })
    expect(html).toContain('No workspace open')
    expect(html).toContain('Select a worktree or session in the sidebar.')
    expect(html).not.toContain('role="tabpanel"')
  })

  it('shows the no-session empty state for an active worktree', () => {
    const html = render(stateWith([], null))
    expect(html).toContain('No session open')
    expect(html).toContain('Select a session in this worktree.')
  })

  it('keeps every tab pane mounted and hides inactive ones', () => {
    const first = tab('ses_a', 'Session A')
    const second = tab('ses_b', 'Session B', 'exited')
    const html = render(stateWith([first, second], second.key))
    const host = document.createElement('div')
    host.innerHTML = html

    const panels = host.querySelectorAll('[role="tabpanel"]')
    expect(panels).toHaveLength(2)
    expect(panels[0]?.hasAttribute('hidden')).toBe(true)
    expect(panels[1]?.hasAttribute('hidden')).toBe(false)
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2)
    expect(host.textContent).toContain('View only')
    expect(host.textContent).not.toContain('No session open')
  })

  it('hides the active pane when the surface is hidden', () => {
    const first = tab('ses_a', 'Session A')
    const html = render(stateWith([first], first.key), false)
    const host = document.createElement('div')
    host.innerHTML = html
    const panel = host.querySelector('[role="tabpanel"]')

    expect(panel?.hasAttribute('hidden')).toBe(true)
  })
})
