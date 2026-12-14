import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiffPane } from '@shared/workbench/files/DiffPane'

const PATCH = [
  'diff --git a/a.txt b/a.txt',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,10 +1,10 @@',
  ' line1',
  ' line2',
  ' line3',
  ' line4',
  ' line5',
  ' line6',
  '-old',
  '+new',
  ' line8',
  ' line9',
  ' line10',
  '',
].join('\n')

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('DiffPane', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonResponse(200, { patch: PATCH, truncated: false, additions: 1, deletions: 1 })))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  it('renders a read-only patch and expands collapsed context', async () => {
    await act(async () => {
      root.render(createElement(DiffPane, {
        hostId: 'hst_1',
        worktreeId: 'wt_1',
        path: 'a.txt',
        from: 'parent',
        to: 'commit',
        revisionLabel: 'abc12345',
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(document.body.textContent).toContain('Read-only')
    expect(document.body.textContent).toContain('+1')
    expect(document.body.textContent).toContain('−1')
    expect(document.body.textContent).toContain('old')
    expect(document.body.textContent).toContain('new')
    expect(document.body.textContent).not.toContain('line3')

    const collapse = Array.from(document.querySelectorAll('button')).find(
      (element) => element.textContent?.includes('unchanged lines'),
    )
    expect(collapse).toBeDefined()
    await act(async () => {
      collapse?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('line3')
    expect(document.body.textContent).toContain('Collapse')
  })
})
