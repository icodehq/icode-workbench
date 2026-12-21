import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { resetReviewStoreForTests } from '@shared/workbench/review/review-store'
import { DiffPane } from './DiffPane'

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,3 @@',
  ' context one',
  '-old line',
  '+new line',
  ' context two',
  '',
].join('\n')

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

async function flush(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 10))
  await new Promise((resolve) => window.setTimeout(resolve, 10))
}

describe('DiffPane review integration', () => {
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

  it('creates an inline thread and opens Finish review from a working diff', async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> | undefined }> = []
    const created: ReviewThread = {
      id: 'rvt_1',
      worktreeId: 'wt_1',
      filePath: 'src/a.ts',
      side: 'new',
      line: 1,
      excerpt: 'context one',
      scope: 'unstaged',
      comments: [{ id: 'rvc_1', body: 'Keep this context line', createdAt: 10, updatedAt: 10 }],
      createdAt: 10,
      updatedAt: 10,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, method: init?.method ?? 'GET', body })
      if (url.includes('/git/diff')) return jsonResponse({ patch: PATCH, truncated: false, additions: 1, deletions: 1 })
      if (url.endsWith('/review/threads') && init?.method === 'POST') return jsonResponse({ thread: created })
      if (url.endsWith('/review')) return jsonResponse({ threads: [], views: [] })
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({
          sessions: [{
            id: 'ses_1', worktreeId: 'wt_1', title: 'Fix token refresh', kind: 'terminal',
            harness: 'claude', providerId: '', state: 'live', exitCode: null, exitRequested: false,
            error: null, resumeAvailable: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
          }],
          truncated: false,
        })
      }
      return jsonResponse({ error: { code: 'not_found', message: `unexpected ${url}` } }, 404)
    }))

    await act(async () => {
      root.render(createElement(DiffPane, {
        hostId: 'hst_1',
        worktreeId: 'wt_1',
        path: 'src/a.ts',
        from: '',
        to: '',
        scope: 'unstaged',
        preferredSessionId: 'ses_1',
      }))
      await flush()
    })
    expect(container.textContent).toContain('new line')

    const add = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Add a review comment on line 1"]',
    )
    if (!add) throw new Error('add note button missing')
    await act(async () => {
      add.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-review-composer] textarea')
    if (!textarea) throw new Error('composer missing')
    await act(async () => {
      setText(textarea, 'Keep this context line')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const save = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Add comment')
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
    })

    expect(requests.find((entry) => entry.url.endsWith('/review/threads'))?.body).toEqual({
      filePath: 'src/a.ts',
      side: 'new',
      line: 1,
      excerpt: 'context one',
      scope: 'unstaged',
      body: 'Keep this context line',
    })
    expect(container.textContent).toContain('Review in progress · 1 comment')
    expect(container.textContent).toContain('Keep this context line')

    const finish = [...container.querySelectorAll<HTMLButtonElement>('[data-review-bar] button')]
      .find((button) => button.textContent?.trim() === 'Finish review')
    await act(async () => {
      finish?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
    })
    expect(document.body.textContent).toContain('Finish review')
    expect(document.body.textContent).toContain('Claude Code')
    expect(document.body.textContent).toContain('Fix token refresh')
    expect(document.body.textContent).toContain('src/a.ts')
  })
})
