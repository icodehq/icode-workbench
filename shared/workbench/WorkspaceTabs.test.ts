import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionState } from '@shared/client/types/session'
import { WorkspaceTabs } from '@shared/workbench/WorkspaceTabs'
import type { WorkspaceTab } from '@shared/workbench/workspace-tabs'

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

const tabs = [
  tab('ses_a', 'Session A'),
  tab('ses_b', 'Session B', 'exited'),
  tab('ses_c', 'Session C', 'starting'),
]

describe('WorkspaceTabs', () => {
  it('renders line-tab semantics and close labels', () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceTabs, {
        tabs,
        activeKey: tabs[1]?.key ?? null,
        onActivate: () => {},
        onClose: () => {},
      }),
    )

    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('aria-selected="false"')
    expect(html).toContain('aria-label="Session A, Running"')
    expect(html).toContain('aria-label="Session B, Stopped"')
    expect(html).toContain('aria-label="Close Session A"')
    expect(html).not.toContain('View only')
  })

  it('renders a file tab without a lifecycle badge', () => {
    const file: WorkspaceTab = {
      kind: 'file',
      key: 'file:hst_1:repo_1:wt_main:src%2Fmain.ts',
      hostId: 'hst_1',
      repoId: 'repo_1',
      worktreeId: 'wt_main',
      path: 'src/main.ts',
      title: 'main.ts',
      preview: false,
      pinned: true,
    }
    const html = renderToStaticMarkup(
      createElement(WorkspaceTabs, {
        tabs: [file],
        activeKey: file.key,
        onActivate: () => {},
        onClose: () => {},
      }),
    )

    expect(html).toContain('aria-label="main.ts"')
    expect(html).toContain('aria-selected="true"')
    expect(html).not.toContain('Running')
  })
})

describe('WorkspaceTabs interaction', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function Harness(): ReactElement {
    const [items, setItems] = useState<WorkspaceTab[]>(tabs)
    const [activeKey, setActiveKey] = useState<string | null>(tabs[0]?.key ?? null)
    const [closed, setClosed] = useState<string[]>([])

    function close(key: string): void {
      const index = items.findIndex((entry) => entry.key === key)
      const next = items.filter((entry) => entry.key !== key)
      setClosed((current) => [...current, key])
      setItems(next)
      if (key === activeKey) {
        setActiveKey(next[index]?.key ?? next[index - 1]?.key ?? null)
      }
    }

    return createElement(
      'div',
      null,
      createElement(WorkspaceTabs, {
        tabs: items,
        activeKey,
        onActivate: setActiveKey,
        onClose: close,
      }),
      createElement('div', { 'data-testid': 'active' }, activeKey ?? 'none'),
      createElement('div', { 'data-testid': 'closed' }, closed.join(',')),
    )
  }

  async function renderHarness(): Promise<void> {
    await act(async () => {
      root.render(createElement(Harness))
    })
  }

  function tabElements(): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
  }

  function active(): string | null {
    return container.querySelector('[data-testid="active"]')?.textContent ?? null
  }

  async function click(element: Element | null): Promise<void> {
    expect(element).not.toBeNull()
    await act(async () => {
      element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  async function press(element: Element | null, key: string): Promise<void> {
    expect(element).not.toBeNull()
    await act(async () => {
      element?.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      }))
    })
  }

  it('activates a tab on click', async () => {
    await renderHarness()
    const [, second] = tabElements()

    await click(second ?? null)

    expect(active()).toBe(tabs[1]?.key)
    expect(second?.getAttribute('aria-selected')).toBe('true')
  })

  it('moves activation with arrows and Home/End', async () => {
    await renderHarness()
    const [first] = tabElements()

    await press(first ?? null, 'ArrowRight')
    expect(active()).toBe(tabs[1]?.key)

    await press(tabElements()[1] ?? null, 'End')
    expect(active()).toBe(tabs[2]?.key)

    await press(tabElements()[2] ?? null, 'Home')
    expect(active()).toBe(tabs[0]?.key)
  })

  it('reorders with Alt+Arrow while keeping arrow activation intact', async () => {
    const onReorder = vi.fn()
    await act(async () => {
      root.render(createElement(WorkspaceTabs, {
        tabs,
        activeKey: tabs[0]?.key ?? null,
        onActivate: () => {},
        onReorder,
        onClose: () => {},
      }))
    })
    const first = tabElements()[0]
    expect(first).toBeDefined()
    await act(async () => {
      first?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(onReorder).toHaveBeenCalledWith(tabs[0]?.key, 1)
  })

  it('closes with Delete and activates the right neighbour', async () => {
    await renderHarness()
    const [, second] = tabElements()
    await click(second ?? null)

    await press(tabElements()[1] ?? null, 'Delete')

    expect(active()).toBe(tabs[2]?.key)
    expect(container.querySelector('[data-testid="closed"]')?.textContent).toBe(tabs[1]?.key)
  })

  it('opens the context menu for session tabs with the mouse and keyboard', async () => {
    const onTabContextMenu = vi.fn()
    await act(async () => {
      root.render(createElement(WorkspaceTabs, {
        tabs,
        activeKey: tabs[0]?.key ?? null,
        onActivate: () => {},
        onClose: () => {},
        onTabContextMenu,
      }))
    })
    const [first] = tabElements()
    expect(first).toBeDefined()

    await act(async () => {
      first?.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 120,
        clientY: 30,
      }))
    })
    expect(onTabContextMenu).toHaveBeenCalledTimes(1)
    expect(onTabContextMenu.mock.calls[0]?.[0]).toBe(tabs[0])
    expect(onTabContextMenu.mock.calls[0]?.[1]).toMatchObject({ x: 120, y: 30 })

    onTabContextMenu.mockClear()
    await act(async () => {
      first?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'F10',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(onTabContextMenu).toHaveBeenCalledTimes(1)
    expect(onTabContextMenu.mock.calls[0]?.[0]).toBe(tabs[0])
  })

  it('does not open a context menu on file tabs', async () => {
    const onTabContextMenu = vi.fn()
    const file: WorkspaceTab = {
      kind: 'file',
      key: 'file:hst_1:repo_1:wt_main:src%2Fmain.ts',
      hostId: 'hst_1',
      repoId: 'repo_1',
      worktreeId: 'wt_main',
      path: 'src/main.ts',
      title: 'main.ts',
      preview: false,
      pinned: true,
    }
    await act(async () => {
      root.render(createElement(WorkspaceTabs, {
        tabs: [file],
        activeKey: file.key,
        onActivate: () => {},
        onClose: () => {},
        onTabContextMenu,
      }))
    })
    await act(async () => {
      tabElements()[0]?.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(onTabContextMenu).not.toHaveBeenCalled()
  })

  it('does not activate the tab when its close button is clicked', async () => {
    await renderHarness()
    const closeB = container.querySelector('button[aria-label="Close Session B"]')

    await click(closeB)

    expect(active()).toBe(tabs[0]?.key)
    expect(container.querySelector('[data-testid="closed"]')?.textContent).toBe(tabs[1]?.key)
  })
})
