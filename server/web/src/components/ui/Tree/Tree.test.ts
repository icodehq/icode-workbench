import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Tree } from './Tree'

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
