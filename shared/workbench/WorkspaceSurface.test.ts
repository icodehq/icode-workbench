import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SessionState } from '@shared/client/types/session'
import { WorkspaceSurface } from '@shared/workbench/WorkspaceSurface'
import type { WorkspaceTab, WorkspaceTabsState } from '@shared/workbench/workspace-tabs'

const { renameSessionMock } = vi.hoisted(() => ({ renameSessionMock: vi.fn() }))
vi.mock('@shared/client/api/sessions', () => ({ renameSession: renameSessionMock }))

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

  it('renders the combined review tab', () => {
    const review: WorkspaceTab = {
      kind: 'review',
      key: 'review:hst_1:repo_1:wt_main',
      hostId: 'hst_1',
      repoId: 'repo_1',
      worktreeId: 'wt_main',
      title: 'All changes',
    }
    const html = render(stateWith([review], review.key))
    expect(html).toContain('All changes')
    expect(html).toContain('data-all-changes')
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

describe('WorkspaceSurface session tab menu', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    renameSessionMock.mockReset()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  const live = tab('ses_a', 'Session A')
  const ended = tab('ses_b', 'Session B', 'exited')

  function menuItem(text: string): HTMLButtonElement {
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((entry) => entry.textContent?.trim() === text)
    expect(item).toBeDefined()
    return item as HTMLButtonElement
  }

  function labels(): string[] {
    return Array.from(document.querySelectorAll('[role="menuitem"]'))
      .map((entry) => entry.textContent?.trim() ?? '')
  }

  async function renderMenu(
    index: number,
    props: Partial<Parameters<typeof WorkspaceSurface>[0]> = {},
  ) {
    await act(async () => {
      root.render(createElement(WorkspaceSurface, {
        state: stateWith([live, ended], live.key),
        visible: true,
        onActivateTab: () => {},
        onCloseTab: () => {},
        onTabState: () => {},
        ...props,
      }))
    })
    const target = container.querySelectorAll<HTMLElement>('[role="tab"]')[index]
    expect(target).toBeDefined()
    await act(async () => {
      target?.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 20,
      }))
    })
  }

  it('shows view and lifecycle actions for a live session', async () => {
    const onSessionAction = vi.fn()
    await renderMenu(0, { onSessionAction })

    expect(labels()).toEqual([
      'Close tab',
      'Close other sessions',
      'Close sessions to the right',
      'Rename session',
      'Stop session',
    ])
    await act(async () => {
      menuItem('Stop session').click()
    })
    expect(onSessionAction).toHaveBeenCalledWith(
      'stop',
      { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_main', sessionId: 'ses_a' },
      'Session A',
    )
  })

  it('shows Remove instead of Stop for an ended session', async () => {
    const onSessionAction = vi.fn()
    await renderMenu(1, { onSessionAction })

    expect(labels()).toContain('Remove session…')
    expect(labels()).not.toContain('Stop session')
    await act(async () => {
      menuItem('Remove session…').click()
    })
    expect(onSessionAction).toHaveBeenCalledWith(
      'remove',
      { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_main', sessionId: 'ses_b' },
      'Session B',
    )
  })

  it('closes only the other session tabs', async () => {
    const onCloseTabs = vi.fn()
    await renderMenu(0, { onCloseTabs })

    await act(async () => {
      menuItem('Close other sessions').click()
    })
    expect(onCloseTabs).toHaveBeenCalledWith(worktreeKey, [ended.key], live.key)
  })

  it('renames the session and updates its snapshot', async () => {
    const onSessionSnapshot = vi.fn()
    const renamed: Session = {
      id: 'ses_a',
      worktreeId: 'wt_main',
      title: 'Renamed session',
      harness: 'claude',
      providerId: '',
      state: 'live',
      exitCode: null,
      exitRequested: false,
      error: null,
      resumeAvailable: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    renameSessionMock.mockResolvedValue({ session: renamed })
    await renderMenu(0, { onSessionSnapshot })

    await act(async () => {
      menuItem('Rename session').click()
    })
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, 'Renamed session')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(renameSessionMock).toHaveBeenCalledWith('hst_1', 'ses_a', 'Renamed session')
    expect(onSessionSnapshot).toHaveBeenCalledWith(
      { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_main', sessionId: 'ses_a' },
      renamed,
    )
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
