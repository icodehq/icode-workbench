import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
