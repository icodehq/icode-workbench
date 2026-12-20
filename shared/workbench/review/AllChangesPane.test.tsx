import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitDiff, GitStatus } from '@shared/client/types/git'
import type { ReviewFileView, ReviewThread } from '@shared/client/types/review'
import { resetWorktreeStatusStore } from '@shared/workbench/worktree-status-store'
import { AllChangesPane } from './AllChangesPane'
import { diffContentHash } from './review-anchors'
import { resetReviewStoreForTests } from './review-store'

const PATCH_A = [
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

const PATCH_NEW = [
  'diff --git a/src/new.ts b/src/new.ts',
  '--- /dev/null',
  '+++ b/src/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const fresh = true',
  '+export const done = true',
  '',
].join('\n')

const identity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }

async function flush(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 20))
  await new Promise((resolve) => window.setTimeout(resolve, 20))
}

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
    statusLength: 2,
    conflicted: [],
    staged: [],
    unstaged: [{ path: 'src/a.ts', code: ' M', area: 'unstaged', status: 'modified' }],
    untracked: [{ path: 'src/new.ts', code: '??', area: 'untracked', status: 'untracked' }],
  }
}

function thread(overrides: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id: 'rvt_1',
    worktreeId: 'wt_1',
    filePath: 'src/a.ts',
    side: 'new',
    line: 2,
    excerpt: 'new line',
    scope: 'unstaged',
    comments: [{ id: 'rvc_1', body: 'Handle the empty token', createdAt: 1, updatedAt: 1 }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('AllChangesPane', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
    resetWorktreeStatusStore()
    // happy-dom has IntersectionObserver but never reports intersections.
    vi.stubGlobal('IntersectionObserver', undefined)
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

  it('stacks every changed file with inline threads and Viewed state', async () => {
    const views: ReviewFileView[] = [{
      filePath: 'src/new.ts',
      diffHash: diffContentHash(PATCH_NEW),
      viewedAt: 5,
    }]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.includes('/git/diff')) {
        const path = body?.path
        const result: GitDiff = path === 'src/new.ts'
          ? { patch: PATCH_NEW, truncated: false, additions: 2, deletions: 0 }
          : { patch: PATCH_A, truncated: false, additions: 1, deletions: 1 }
        return jsonResponse(result)
      }
      if (url.endsWith('/review')) return jsonResponse({ threads: [thread()], views })
      if (url.includes('/review/views')) {
        const next = body as { filePath: string; diffHash: string; viewed: boolean }
        if (next.viewed) views.push({ filePath: next.filePath, diffHash: next.diffHash, viewedAt: 9 })
        return jsonResponse({ views })
      }
      return jsonResponse({ error: { code: 'not_found', message: 'unexpected request' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    await act(async () => {
      root.render(createElement(AllChangesPane, { identity }))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })

    const text = container.textContent ?? ''
    expect(text).toContain('All changes')
    expect(text).toContain('Review in progress · 1 comment')
    expect(text).toContain('Handle the empty token')
    expect(text).toContain('src/a.ts')
    expect(text).toContain('src/new.ts')
    expect(text).toContain('new line')
    const sections = [...container.querySelectorAll<HTMLElement>('[data-review-file-section]')]
    expect(sections.map((section) => section.getAttribute('data-review-file-section'))).toEqual([
      'src/a.ts',
      'src/new.ts',
    ])

    const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0]?.checked).toBe(false)
    expect(checkboxes[1]?.checked).toBe(true)

    await act(async () => {
      checkboxes[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 10))
    })
    const viewsCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/review/views'))
    expect(viewsCall).toBeDefined()
    const sentBody = JSON.parse(String(viewsCall?.[1]?.body)) as Record<string, unknown>
    expect(sentBody).toEqual({
      filePath: 'src/a.ts',
      diffHash: diffContentHash(PATCH_A),
      viewed: true,
    })
    expect(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.checked).toBe(true)
  })

  it('stages a hunk from a file section', async () => {
    let applyBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.includes('/git/applyPatch')) {
        applyBody = body
        return jsonResponse({ path: 'src/a.ts', mode: 'stage' })
      }
      if (url.includes('/git/diff')) {
        if (body?.path === 'src/new.ts') return jsonResponse({ patch: PATCH_NEW, truncated: false })
        return jsonResponse({ patch: PATCH_A, truncated: false })
      }
      if (url.endsWith('/review')) return jsonResponse({ threads: [], views: [] })
      return jsonResponse({}, 404)
    }))

    await act(async () => {
      root.render(createElement(AllChangesPane, { identity }))
      await flush()
    })
    const stage = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Stage hunk')
    if (!stage) throw new Error('stage hunk button missing')
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
    })
    expect(applyBody?.path).toBe('src/a.ts')
    expect(applyBody?.mode).toBe('stage')
    expect(String(applyBody?.patch)).toContain('@@ -1,3 +1,3 @@')
  })

  it('shows unresolved threads whose anchor disappeared as outdated', async () => {
    const outdated = thread({
      id: 'rvt_gone',
      line: 99,
      excerpt: 'removed line that no longer exists',
      comments: [{ id: 'rvc_gone', body: 'Still worth checking', createdAt: 1, updatedAt: 1 }],
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.includes('/git/diff')) return jsonResponse({ patch: PATCH_A, truncated: false })
      if (url.endsWith('/review')) return jsonResponse({ threads: [outdated], views: [] })
      return jsonResponse({}, 404)
    }))
    await act(async () => {
      root.render(createElement(AllChangesPane, { identity }))
      await flush()
    })
    expect(container.textContent).toContain('Outdated review threads')
    expect(container.textContent).toContain('Still worth checking')
    expect(container.querySelector('[data-review-status="pending"]')).not.toBeNull()
  })

  it('opens the inline composer from a diff line', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/git/status')) return jsonResponse(status())
      if (url.includes('/git/diff')) return jsonResponse({ patch: PATCH_A, truncated: false })
      if (url.endsWith('/review')) return jsonResponse({ threads: [], views: [] })
      return jsonResponse({}, 404)
    }))

    await act(async () => {
      root.render(createElement(AllChangesPane, { identity }))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
      await new Promise((resolve) => window.setTimeout(resolve, 20))
    })

    const addButtons = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label^="Add a review comment"]')]
    expect(addButtons.length).toBeGreaterThan(0)
    await act(async () => {
      addButtons[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('[data-review-composer]')).not.toBeNull()
    expect(container.querySelector<HTMLTextAreaElement>('[data-review-composer] textarea')?.placeholder)
      .toBe('What should change on this line?')
  })
})
