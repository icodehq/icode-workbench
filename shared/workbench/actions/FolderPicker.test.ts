import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { BrowseResult } from '@shared/client/types/onboarding'
import { FolderPicker, type FolderPickerProps } from '@shared/workbench/actions/FolderPicker'

type BrowseFn = NonNullable<FolderPickerProps['browse']>

function listing(
  path: string,
  parent: string,
  entries: BrowseResult['entries'],
  showHidden = false,
): BrowseResult {
  return {
    path,
    parent,
    home: '/home/u',
    entries: showHidden
      ? [...entries, { name: '.config', path: `${path}/.config`, hasGit: false }]
      : entries,
    truncated: false,
  }
}

const homeEntries: BrowseResult['entries'] = [
  { name: 'project', path: '/home/u/project', hasGit: false },
  { name: 'repo', path: '/home/u/repo', hasGit: true },
]

function defaultBrowse(showHidden: boolean): BrowseFn {
  return async ({ path }) => {
    switch (path) {
      case undefined:
      case '':
      case '/home/u':
        return listing('/home/u', '/home', homeEntries, showHidden)
      case '/home/u/project':
        return listing('/home/u/project', '/home/u', [], showHidden)
      case '/home':
        return listing('/home', '/', [], showHidden)
      default:
        return listing(path, '/home/u', [], showHidden)
    }
  }
}

describe('FolderPicker', () => {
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

  async function flush() {
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  async function render(props: {
    browse?: BrowseFn
    initialPath?: string
    onSelect?: (path: string) => void
    onCancel?: () => void
  } = {}) {
    await act(async () => {
      root.render(createElement(FolderPicker, {
        hostId: 'hst_1',
        hostName: 'dev',
        initialPath: props.initialPath,
        browse: props.browse ?? defaultBrowse(false),
        onSelect: props.onSelect ?? (() => {}),
        onCancel: props.onCancel,
      }))
    })
    await flush()
  }

  function button(text: string): HTMLButtonElement {
    const match = Array.from(container.querySelectorAll('button')).find(
      (entry) => entry.textContent?.trim() === text,
    )
    expect(match).toBeDefined()
    return match as HTMLButtonElement
  }

  function input(): HTMLInputElement {
    const element = container.querySelector<HTMLInputElement>('input[aria-label="Folder path"]')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  it('opens at home, marks Git folders, and selects the current folder', async () => {
    const onSelect = vi.fn()
    await render({ onSelect })

    expect(input().value).toBe('/home/u')
    expect(container.textContent).toContain('project')
    expect(container.textContent).toContain('repo')
    expect(container.textContent).toContain('Git')

    await act(async () => {
      button('project').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
    expect(input().value).toBe('/home/u/project')
    expect(container.textContent).toContain('No folders here.')

    await act(async () => {
      button('Use this folder').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onSelect).toHaveBeenCalledWith('/home/u/project')
  })

  it('navigates Home and Up', async () => {
    await render()

    await act(async () => {
      button('Home').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
    expect(input().value).toBe('/home/u')

    await act(async () => {
      button('Up').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
    expect(input().value).toBe('/home')
  })

  it('requests hidden folders when the toggle is enabled', async () => {
    const calls: Array<{ path?: string; showHidden?: boolean }> = []
    const base = defaultBrowse(true)
    const browse: BrowseFn = async (options) => {
      calls.push(options)
      return base(options)
    }
    await render({ browse })

    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    await act(async () => {
      checkbox?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()

    expect(calls[calls.length - 1]?.showHidden).toBe(true)
    expect(container.textContent).toContain('.config')
  })

  it('shows a browse error and keeps the path field usable', async () => {
    const browse: BrowseFn = async () => {
      throw new ApiError(404, 'path_not_found', 'That folder does not exist.')
    }
    await render({ browse })

    expect(container.textContent).toContain('That folder does not exist.')
    expect(input().disabled).toBe(false)
  })

  it('cancels through the footer control', async () => {
    const onCancel = vi.fn()
    await render({ onCancel })
    await act(async () => {
      button('Cancel').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
