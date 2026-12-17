import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SearchPanel } from './SearchPanel'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('SearchPanel scope', () => {
  it('prefills the include pattern and clears the folder scope', async () => {
    const onClearScope = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(SearchPanel, {
        identity: { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' },
        scopePath: 'src/components',
        onClearScope,
        onOpenFile: () => undefined,
      }))
    })
    expect(container.textContent).toContain('Searching in src/components')
    const include = container.querySelector<HTMLInputElement>('input[aria-label="Files to include"]')
    expect(include?.value).toBe('src/components/**')
    const clear = container.querySelector<HTMLButtonElement>('button[aria-label="Clear search scope"]')
    await act(async () => { clear?.click() })
    expect(onClearScope).toHaveBeenCalledTimes(1)
    expect(include?.value).toBe('')
  })
})
