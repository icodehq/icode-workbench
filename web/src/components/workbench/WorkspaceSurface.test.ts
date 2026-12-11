import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SessionState } from '@shared/client/types/session'
import { WorkspaceSurface } from './WorkspaceSurface'
import type { WorkspaceTab, WorkspaceTabsState } from './workspace-tabs'

vi.mock('@shared/session/SessionTabPane', async () => {
  const { createElement: h, useState } = await import('react')
  let nextInstance = 0
  return {
    SessionTabPane: (props: { tab: { state: SessionState } }) => {
      // A state initializer runs once per mount, so the attribute identifies
      // the mounted pane instance across rerenders.
      const [instance] = useState(() => `pane-${nextInstance++}`)
      return h('div', {
        'data-pane-instance': instance,
        'data-session-state': props.tab.state,
      })
    },
  }
})

const worktreeKey = 'worktree:hst_1:repo_1:wt_main'

function tab(id: string, title: string, state: SessionState = 'live'): WorkspaceTab {
  return {
    kind: "session",
    key: `session:hst_1:repo_1:wt_main:${id}`,
    hostId: 'hst_1',
    repoId: 'repo_1',
    worktreeId: 'wt_main',
    sessionId: id,
    title,
    state,
    attachRevision: 0,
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
    expect(html).toContain('Start a session or browse the files in this worktree.')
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

describe('WorkspaceSurface terminal attachment', () => {
  it('remounts the terminal only when the attach revision changes', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const props = (state: WorkspaceTabsState) => ({
      state,
      visible: true,
      onActivateTab: () => {},
      onCloseTab: () => {},
      onTabState: () => {},
    })
    const instance = () => container
      .querySelector('[data-pane-instance]')
      ?.getAttribute('data-pane-instance')

    try {
      const first = tab('ses_a', 'Session A')
      await act(async () => {
        root.render(createElement(WorkspaceSurface, props(stateWith([first], first.key))))
      })
      const initial = instance()
      expect(initial).toBeDefined()

      const relaunched = { ...first, attachRevision: 1, state: 'live' as const }
      await act(async () => {
        root.render(createElement(WorkspaceSurface, props(stateWith([relaunched], relaunched.key))))
      })
      const remounted = instance()
      expect(remounted).toBeDefined()
      expect(remounted).not.toBe(initial)

      const renamed = { ...relaunched, title: 'Renamed session' }
      await act(async () => {
        root.render(createElement(WorkspaceSurface, props(stateWith([renamed], renamed.key))))
      })
      expect(instance()).toBe(remounted)
    } finally {
      await act(async () => {
        root.unmount()
      })
      container.remove()
    }
  })
})
