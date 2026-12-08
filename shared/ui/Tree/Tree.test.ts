import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Tree, type TreeNode } from './Tree'

const data = [
  { key: 'host:dev', title: 'dev-wsl' },
  {
    key: 'repo:atlas',
    title: 'atlas-console',
    children: [{ key: 'worktree:main', title: 'main' }],
  },
]

describe('Tree', () => {
  it('renders controlled tree semantics', () => {
    const html = renderToStaticMarkup(
      createElement(Tree, {
        treeData: data,
        expandedKeys: ['repo:atlas'],
        selectedKeys: ['repo:atlas'],
        ariaLabel: 'Workbench tree',
      }),
    )
    expect(html).toContain('role="tree"')
    expect(html).toContain('role="treeitem"')
    expect(html).toContain('aria-level="1"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('main')
  })

  it('renders a custom title', () => {
    const html = renderToStaticMarkup(
      createElement(Tree, {
        treeData: data,
        titleRender: (node: { title: unknown }) => `Custom ${String(node.title)}`,
      }),
    )
    expect(html).toContain('Custom dev-wsl')
  })
})

describe('Tree lazy loading', () => {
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

  async function renderHarness(onLoad: (node: TreeNode) => Promise<void>) {
    function Harness(): ReactElement {
      const [treeData, setTreeData] = useState<TreeNode[]>([
        { key: 'host:1', title: 'Host', isLeaf: false },
      ])
      return createElement(Tree, {
        treeData,
        ariaLabel: 'Lazy tree',
        loadData: async (node: TreeNode) => {
          await onLoad(node)
          setTreeData((current) => current.map((entry) => (
            entry.key === node.key ? { ...entry, children: [] } : entry
          )))
        },
      })
    }

    await act(async () => {
      root.render(createElement(Harness))
    })
  }

  async function clickSwitcher() {
    const switcher = container.querySelector('[role="treeitem"] [role="button"]')
    expect(switcher).not.toBeNull()
    await act(async () => {
      switcher?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  it('loads a node only once, even when it resolves to no children', async () => {
    let calls = 0
    await renderHarness(async () => {
      calls += 1
    })

    await clickSwitcher()
    expect(calls).toBe(1)

    await clickSwitcher()
    await clickSwitcher()
    expect(calls).toBe(1)
  })

  it('retries a rejected load on the next expand', async () => {
    let calls = 0
    await renderHarness(async () => {
      calls += 1
      if (calls === 1) throw new Error('host_offline')
    })

    await clickSwitcher()
    expect(calls).toBe(1)

    await clickSwitcher()
    await clickSwitcher()
    expect(calls).toBe(2)
  })
})

describe('Tree row menus', () => {
  let container: HTMLDivElement
  let root: Root

  const menuData: TreeNode[] = [
    { key: 'host:dev', title: 'dev-wsl', menu: true, menuLabel: 'dev-wsl' },
    { key: 'empty:1', title: 'No repositories', selectable: false },
  ]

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

  function row(key: string): HTMLElement {
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    const match = rows.find((entry) => entry.textContent?.includes(key))
    expect(match).toBeDefined()
    return match as HTMLElement
  }

  function trigger(label: string): HTMLButtonElement | null {
    return container.querySelector<HTMLButtonElement>(
      `button[aria-label="Actions for ${label}"]`,
    )
  }

  it('renders a trigger only on rows that opted in', () => {
    const html = renderToStaticMarkup(
      createElement(Tree, {
        treeData: menuData,
        selectedKeys: ['host:dev'],
        onNodeMenu: () => {},
      }),
    )
    expect(html).toContain('aria-label="Actions for dev-wsl"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html.match(/tree-row-menu/g)).toHaveLength(1)

    const host = document.createElement('div')
    host.innerHTML = html
    const selectedTrigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for dev-wsl"]',
    )
    expect(selectedTrigger?.getAttribute('tabindex')).toBe('0')
    expect(host.querySelector('button[aria-label="Actions for No repositories"]')).toBeNull()
  })

  it('keeps an unselected trigger out of the tab order', () => {
    const html = renderToStaticMarkup(
      createElement(Tree, {
        treeData: menuData,
        selectedKeys: [],
        onNodeMenu: () => {},
      }),
    )
    const host = document.createElement('div')
    host.innerHTML = html
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="Actions for dev-wsl"]')
        ?.getAttribute('tabindex'),
    ).toBe('-1')
  })

  it('opens from the trigger without selecting the row', async () => {
    const onSelect = vi.fn()
    const onMenu = vi.fn()
    await act(async () => {
      root.render(createElement(Tree, {
        treeData: menuData,
        selectedKeys: ['host:dev'],
        onSelect,
        onNodeMenu: onMenu,
      }))
    })

    const button = trigger('dev-wsl')
    expect(button).not.toBeNull()
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(onMenu).toHaveBeenCalledTimes(1)
    expect(onMenu.mock.calls[0]?.[0]).toMatchObject({ key: 'host:dev' })
    expect(onMenu.mock.calls[0]?.[1]).toMatchObject({ element: button })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('opens at the pointer on right-click', async () => {
    const onMenu = vi.fn()
    await act(async () => {
      root.render(createElement(Tree, {
        treeData: menuData,
        onNodeMenu: onMenu,
      }))
    })

    await act(async () => {
      row('dev-wsl').dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: 120,
        clientY: 44,
      }))
    })

    expect(onMenu).toHaveBeenCalledTimes(1)
    expect(onMenu.mock.calls[0]?.[1]).toMatchObject({ x: 120, y: 44 })
  })

  it('opens from Shift+F10 on the focused row', async () => {
    const onMenu = vi.fn()
    await act(async () => {
      root.render(createElement(Tree, {
        treeData: menuData,
        onNodeMenu: onMenu,
      }))
    })

    await act(async () => {
      row('dev-wsl').dispatchEvent(new KeyboardEvent('keydown', {
        key: 'F10',
        shiftKey: true,
        bubbles: true,
      }))
    })

    expect(onMenu).toHaveBeenCalledTimes(1)
    expect(onMenu.mock.calls[0]?.[0]).toMatchObject({ key: 'host:dev' })
  })

  it('opens after a touch long-press and suppresses the following click', async () => {
    vi.useFakeTimers()
    const onSelect = vi.fn()
    const onMenu = vi.fn()
    try {
      await act(async () => {
        root.render(createElement(Tree, {
          treeData: menuData,
          onSelect,
          onNodeMenu: onMenu,
        }))
      })

      const target = row('dev-wsl')
      await act(async () => {
        target.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          pointerType: 'touch',
          pointerId: 3,
          clientX: 30,
          clientY: 60,
        }))
      })
      expect(onMenu).not.toHaveBeenCalled()

      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(onMenu).toHaveBeenCalledTimes(1)
      expect(onMenu.mock.calls[0]?.[1]).toMatchObject({ x: 30, y: 60 })

      await act(async () => {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(onSelect).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not start a row long-press from the menu trigger', async () => {
    vi.useFakeTimers()
    const onMenu = vi.fn()
    try {
      await act(async () => {
        root.render(createElement(Tree, {
          treeData: menuData,
          selectedKeys: ['host:dev'],
          onNodeMenu: onMenu,
        }))
      })

      const button = trigger('dev-wsl')
      expect(button).not.toBeNull()
      await act(async () => {
        button?.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          pointerType: 'touch',
          pointerId: 5,
          clientX: 30,
          clientY: 60,
        }))
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(onMenu).not.toHaveBeenCalled()

      await act(async () => {
        button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(onMenu).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a long-press when the pointer moves', async () => {
    vi.useFakeTimers()
    const onMenu = vi.fn()
    try {
      await act(async () => {
        root.render(createElement(Tree, {
          treeData: menuData,
          onNodeMenu: onMenu,
        }))
      })

      const target = row('dev-wsl')
      await act(async () => {
        target.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          pointerType: 'touch',
          pointerId: 4,
          clientX: 30,
          clientY: 60,
        }))
        target.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          pointerType: 'touch',
          pointerId: 4,
          clientX: 60,
          clientY: 60,
        }))
      })
      await act(async () => {
        vi.advanceTimersByTime(500)
      })
      expect(onMenu).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
