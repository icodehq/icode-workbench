import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { ReviewThreadCard } from './ReviewThreadCard'
import { hasReviewDrafts, resetReviewDraftsForTests } from './review-draft-store'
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

const sentThread: ReviewThread = {
  id: 'rvt_1',
  worktreeId: 'wt_1',
  filePath: 'src/a.ts',
  side: 'new',
  line: 4,
  excerpt: 'const a = 1',
  scope: 'unstaged',
  comments: [{
    id: 'rvc_1',
    body: 'Handle this',
    createdAt: 1,
    updatedAt: 1,
    sentAt: 5,
    sentToSessionId: 'ses_1',
    sentToLabel: 'Claude Code',
  }],
  createdAt: 1,
  updatedAt: 5,
}

describe('ReviewThreadCard', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
    resetReviewDraftsForTests()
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

  it('replies to a sent thread', async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, method: init?.method ?? 'GET', body })
      if (url.endsWith('/threads/rvt_1/comments') && init?.method === 'POST') {
        return jsonResponse({
          thread: {
            ...sentThread,
            comments: [
              ...sentThread.comments,
              { id: 'rvc_2', body: 'Follow up', createdAt: 6, updatedAt: 6 },
            ],
          },
        })
      }
      return jsonResponse({}, 404)
    }))
    await act(async () => {
      root.render(createElement(ReviewThreadCard, { identity, thread: sentThread }))
    })
    expect(container.textContent).toContain('Handle this')
    expect(container.textContent).toContain('Sent to Claude Code')

    const replyButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Reply')
    await act(async () => {
      replyButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    if (!textarea) throw new Error('reply composer missing')
    await act(async () => {
      setText(textarea, 'Follow up')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Reply')
    await act(async () => {
      submit?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(requests).toEqual([{
      url: '/v1/hosts/hst_1/worktrees/wt_1/review/threads/rvt_1/comments',
      method: 'POST',
      body: { body: 'Follow up' },
    }])
  })

  it('tracks unsaved edits and blocks destructive actions until saved or cancelled', async () => {
    const pendingThread: ReviewThread = {
      ...sentThread,
      comments: [{ id: 'rvc_1', body: 'Draft note', createdAt: 1, updatedAt: 1 }],
      updatedAt: 1,
    }
    await act(async () => {
      root.render(createElement(ReviewThreadCard, { identity, thread: pendingThread }))
    })
    const edit = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Edit')
    await act(async () => {
      edit?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    if (!textarea) throw new Error('edit textarea missing')
    expect(textarea.maxLength).toBe(2000)
    await act(async () => {
      setText(textarea, 'Unsaved change')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(hasReviewDrafts()).toBe(true)
    const deleteButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Delete')
    expect(deleteButton?.disabled).toBe(true)
    const cancel = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Cancel')
    await act(async () => {
      cancel?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(hasReviewDrafts()).toBe(false)
  })

  it('edits a pending comment and resolves a sent thread', async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, method: init?.method ?? 'GET', body })
      if (url.endsWith('/comments/rvc_1') && init?.method === 'PATCH') {
        return jsonResponse({ thread: sentThread })
      }
      if (url.endsWith('/threads/rvt_1') && init?.method === 'PATCH') {
        return jsonResponse({ thread: { ...sentThread, resolvedAt: 9 } })
      }
      return jsonResponse({}, 404)
    }))
    const pendingThread: ReviewThread = {
      ...sentThread,
      comments: [{ id: 'rvc_1', body: 'Draft note', createdAt: 1, updatedAt: 1 }],
      updatedAt: 1,
    }
    await act(async () => {
      root.render(createElement(ReviewThreadCard, { identity, thread: pendingThread }))
    })
    const edit = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Edit')
    await act(async () => {
      edit?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')
    if (!textarea) throw new Error('edit textarea missing')
    expect(textarea.value).toBe('Draft note')
    await act(async () => {
      setText(textarea, 'Updated note')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const save = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Save')
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(requests[0]).toEqual({
      url: '/v1/hosts/hst_1/worktrees/wt_1/review/threads/rvt_1/comments/rvc_1',
      method: 'PATCH',
      body: { body: 'Updated note' },
    })

    await act(async () => {
      root.render(createElement(ReviewThreadCard, { identity, thread: sentThread }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const resolve = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Resolve')
    await act(async () => {
      resolve?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(requests[1]).toEqual({
      url: '/v1/hosts/hst_1/worktrees/wt_1/review/threads/rvt_1',
      method: 'PATCH',
      body: { resolved: true },
    })
  })
})
