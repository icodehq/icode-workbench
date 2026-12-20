import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { ReviewNoteComposer } from './ReviewNoteComposer'
import { resetReviewStoreForTests } from './review-store'

const identity = { hostId: 'hst_1', worktreeId: 'wt_1' }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setText(element: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ReviewNoteComposer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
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

  async function renderComposer(onClose = vi.fn()) {
    await act(async () => {
      root.render(createElement(ReviewNoteComposer, {
        identity,
        filePath: 'src/a.ts',
        oldPath: 'src/old.ts',
        scope: 'unstaged',
        anchor: { side: 'new', line: 4, excerpt: 'const a = 1' },
        onClose,
      }))
    })
    return onClose
  }

  it('creates a thread from the inline composer', async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
    const created: ReviewThread = {
      id: 'rvt_1', worktreeId: 'wt_1', filePath: 'src/a.ts', oldPath: 'src/old.ts',
      side: 'new', line: 4, excerpt: 'const a = 1', scope: 'unstaged',
      comments: [{ id: 'rvc_1', body: 'Handle this', createdAt: 1, updatedAt: 1 }],
      createdAt: 1, updatedAt: 1,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, method: init?.method ?? 'GET', body })
      if (url.endsWith('/review/threads') && init?.method === 'POST') {
        return jsonResponse({ thread: created })
      }
      return jsonResponse({}, 404)
    }))
    const onClose = await renderComposer()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    if (!textarea) throw new Error('missing textarea')
    expect(container.textContent).toContain('src/a.ts:4')

    await act(async () => {
      setText(textarea, '  Handle this  ')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const add = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Add comment')
    expect(add?.disabled).toBe(false)
    await act(async () => {
      add?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })

    expect(requests).toHaveLength(1)
    expect(requests[0]?.method).toBe('POST')
    expect(requests[0]?.body).toEqual({
      filePath: 'src/a.ts',
      oldPath: 'src/old.ts',
      side: 'new',
      line: 4,
      excerpt: 'const a = 1',
      scope: 'unstaged',
      body: 'Handle this',
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('keeps the composer open and shows the error when saving fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      error: { code: 'invalid_request', message: 'review comment is too long' },
    }, 400)))
    const onClose = await renderComposer()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    if (!textarea) throw new Error('missing textarea')
    await act(async () => {
      setText(textarea, 'note')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const add = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Add comment')
    await act(async () => {
      add?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(container.textContent).toContain('review comment is too long')
    expect(onClose).not.toHaveBeenCalled()
  })
})
