import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { ReviewNotesShelf } from './ReviewNotesShelf'
import { resetReviewOutdatedCacheForTests } from './review-outdated'
import { resetReviewStoreForTests } from './review-store'

const identity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function sentThread(overrides: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id: 'rvt_1',
    worktreeId: 'wt_1',
    filePath: 'src/a.ts',
    side: 'new',
    line: 7,
    excerpt: 'const token = refresh()',
    scope: 'unstaged',
    comments: [{
      id: 'rvc_1',
      body: 'Handle an empty token',
      createdAt: 1,
      updatedAt: 1,
      sentAt: 2,
      sentToSessionId: 'ses_1',
      sentToLabel: 'Claude Code',
    }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim() === text)
}

describe('ReviewNotesShelf', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
    resetReviewOutdatedCacheForTests()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
    vi.unstubAllGlobals()
  })

  async function render(props: Partial<Parameters<typeof ReviewNotesShelf>[0]> = {}): Promise<void> {
    await act(async () => {
      root.render(createElement(ReviewNotesShelf, { identity, ...props }))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })
  }

  it('shows open threads, opens the diff and resolves a sent thread', async () => {
    const thread = sentThread()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/review/threads/rvt_1') && init?.method === 'PATCH') {
        return jsonResponse({ thread: { ...thread, resolvedAt: 9 } })
      }
      if (url.endsWith('/review')) return jsonResponse({ threads: [thread], views: [] })
      return jsonResponse({ error: { code: 'not_found', message: 'unexpected' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
    const onOpenDiff = vi.fn()

    await render({ onOpenDiff })

    const text = container.textContent ?? ''
    expect(text).toContain('Notes')
    expect(text).toContain('1 sent')
    expect(text).toContain('Handle an empty token')
    expect(text).toContain('src/a.ts')
    expect(text).not.toContain('No review notes yet')

    const threadButton = container.querySelector<HTMLButtonElement>(
      '[data-review-shelf-thread="rvt_1"] button',
    )
    expect(threadButton).not.toBeNull()
    await act(async () => {
      threadButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onOpenDiff).toHaveBeenCalledWith(identity, {
      from: '',
      to: '',
      scope: 'unstaged',
      path: 'src/a.ts',
    })

    const resolve = buttonWithText(container, 'Resolve')
    expect(resolve).toBeDefined()
    await act(async () => {
      resolve?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(container.textContent).toContain('All comments resolved · Ready to commit')
    const resolvedToggle = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-expanded') === 'false' && button.textContent?.includes('Resolved'))
    expect(resolvedToggle).toBeDefined()
    await act(async () => {
      resolvedToggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.textContent).toContain('Reopen')
  })

  it('shows pending review counts and hides Resolve for pending threads', async () => {
    const pending = sentThread({
      comments: [{ id: 'rvc_1', body: 'Draft note', createdAt: 1, updatedAt: 1 }],
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/review')) return jsonResponse({ threads: [pending], views: [] })
      return jsonResponse({}, 404)
    }))

    await render()

    const text = container.textContent ?? ''
    expect(text).toContain('1 pending')
    expect(text).toContain('Pending review')
    expect(text).toContain('Draft note')
    expect(text).toContain('Finish review')
    expect(buttonWithText(container, 'Resolve')).toBeUndefined()
  })

  it('moves threads with missing anchors into the collapsed Outdated section', async () => {
    const outdated = sentThread({ id: 'rvt_old', line: 9, excerpt: 'deleted line' })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/review')) return jsonResponse({ threads: [outdated], views: [] })
      if (url.includes('/git/diff')) {
        return jsonResponse({
          patch: '@@ -1,1 +1,1 @@\n-old line\n+new line\n',
          truncated: false,
        })
      }
      return jsonResponse({}, 404)
    }))

    await render()
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 30))
    })

    const text = container.textContent ?? ''
    expect(text).toContain('1 outdated')
    expect(text).not.toContain('1 sent')
    const toggle = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('Outdated') && button.hasAttribute('aria-expanded'))
    expect(toggle).toBeDefined()
    await act(async () => {
      toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-review-shelf-outdated="rvt_old"]')).not.toBeNull()
    expect(container.textContent).toContain('Resolve')
  })

  it('clears all notes after confirmation', async () => {
    const threads = [
      sentThread(),
      sentThread({
        id: 'rvt_2',
        line: 9,
        comments: [{
          id: 'rvc_2',
          body: 'Second note',
          createdAt: 2,
          updatedAt: 2,
          sentAt: 3,
          sentToLabel: 'Claude Code',
        }],
      }),
    ]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/review/threads/') && init?.method === 'DELETE') {
        return jsonResponse({ deleted: true })
      }
      if (url.endsWith('/review')) return jsonResponse({ threads, views: [] })
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
    await render()

    const clearAll = container.querySelector<HTMLButtonElement>('button[aria-label="Clear all notes"]')
    expect(clearAll).not.toBeNull()
    await act(async () => {
      clearAll?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const confirm = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .find((button) => button.textContent?.trim() === 'Clear all notes')
    expect(confirm).toBeDefined()
    await act(async () => {
      confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 30))
    })
    const deletes = fetchMock.mock.calls.filter(([input, init]) =>
      String(input).includes('/review/threads/') && init?.method === 'DELETE')
    expect(deletes).toHaveLength(2)
    expect(container.textContent).toBe('')
  })

  it('renders nothing when the worktree has no threads', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/review')) return jsonResponse({ threads: [], views: [] })
      return jsonResponse({}, 404)
    }))

    await render()
    expect(container.textContent).toBe('')
  })
})
