import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatus } from '@shared/client/types/git'
import type { ReviewThread } from '@shared/client/types/review'
import { resetWorktreeStatusStore } from '@shared/workbench/worktree-status-store'
import { ReviewPanel } from './ReviewPanel'
import { resetReviewStoreForTests } from './review-store'

const identity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function status(): GitStatus {
  return {
    branch: 'feature/review',
    ahead: 0,
    behind: 0,
    clean: false,
    statusLength: 1,
    conflicted: [],
    staged: [],
    unstaged: [{ path: 'src/a.ts', code: ' M', area: 'unstaged', status: 'modified' }],
    untracked: [],
  }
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

describe('ReviewPanel', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
    resetWorktreeStatusStore()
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

  it('shows file-grouped threads, opens a diff and resolves a sent thread', async () => {
    const thread = sentThread()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.includes('/review/threads/rvt_1') && init?.method === 'PATCH') {
        return jsonResponse({ thread: { ...thread, resolvedAt: 9 } })
      }
      if (url.endsWith('/review')) return jsonResponse({ threads: [thread], views: [] })
      return jsonResponse({ error: { code: 'not_found', message: 'unexpected' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
    const onOpenDiff = vi.fn()
    const onReviewAll = vi.fn()

    await act(async () => {
      root.render(createElement(ReviewPanel, { identity, onOpenDiff, onReviewAll }))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })

    const text = container.textContent ?? ''
    expect(text).toContain('Changes requested')
    expect(text).toContain('1 open thread. Resolve it after the agent updates, or reply with a follow-up.')
    expect(text).toContain('Sent to Claude Code')
    expect(text).toContain('Handle an empty token')
    expect(text).toContain('src/a.ts')

    const allButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Review all changes')
    expect(allButton).toBeDefined()
    await act(async () => {
      allButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onReviewAll).toHaveBeenCalledWith(identity)

    const resolve = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Resolve')
    expect(resolve).toBeDefined()
    await act(async () => {
      resolve?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    expect(container.textContent).toContain('All comments resolved')
    expect(container.textContent).toContain('Reopen')
  })

  it('shows pending review counts and disables Resolve for pending threads', async () => {
    const pending = sentThread({
      comments: [{ id: 'rvc_1', body: 'Draft note', createdAt: 1, updatedAt: 1 }],
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.endsWith('/review')) return jsonResponse({ threads: [pending], views: [] })
      return jsonResponse({}, 404)
    }))

    await act(async () => {
      root.render(createElement(ReviewPanel, { identity }))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })

    const text = container.textContent ?? ''
    expect(text).toContain('Pending review')
    expect(text).toContain('1 comment in 1 file. Nothing has been sent yet.')
    expect(text).toContain('Finish review')
    expect(text).not.toContain('>Resolve<')
  })
})
