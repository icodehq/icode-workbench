import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChangesPanel, clearChangesPanelStatusCache } from '@shared/workbench/scm/ChangesPanel'
import type { ReviewThread } from '@shared/client/types/review'
import { resetReviewOutdatedCacheForTests } from '@shared/workbench/review/review-outdated'
import { resetReviewStoreForTests } from '@shared/workbench/review/review-store'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const identity: WorktreeTabIdentity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }
const README = {
  path: 'README.md',
  code: ' M',
  area: 'unstaged',
  status: 'modified',
  additions: 1,
  deletions: 1,
}

describe('ChangesPanel', () => {
  let container: HTMLDivElement
  let root: Root
  let calls: Array<{ path: string; body: Record<string, unknown> }>
  let staged: boolean
  let reviewThreads: ReviewThread[]
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    clearChangesPanelStatusCache()
    resetReviewStoreForTests()
    resetReviewOutdatedCacheForTests()
    staged = false
    reviewThreads = []
    calls = []
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local')
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>
      calls.push({ path: url.pathname, body })
      if (url.pathname.endsWith('/git/status')) {
        return jsonResponse(200, {
          branch: 'main',
          headOid: 'abc123',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          staged: staged ? [{ ...README, area: 'staged', code: 'M ' }] : [],
          unstaged: staged ? [] : [README],
          untracked: [],
          conflicted: [],
          clean: false,
          statusLength: 1,
          revision: 'rev-1',
        })
      }
      if (url.pathname.endsWith('/git/operationState')) {
        return jsonResponse(200, { operation: '' })
      }
      if (url.pathname.endsWith('/git/remotes')) {
        return jsonResponse(200, { remotes: [] })
      }
      if (url.pathname.endsWith('/review')) {
        return jsonResponse(200, { threads: reviewThreads, views: [] })
      }
      if (url.pathname.endsWith('/git/stage')) {
        staged = true
        return jsonResponse(200, { outcomes: [{ path: 'README.md', outcome: 'applied' }], applied: 1, skipped: 0, failed: 0 })
      }
      if (url.pathname.endsWith('/git/unstage')) {
        staged = false
        return jsonResponse(200, { outcomes: [{ path: 'README.md', outcome: 'applied' }], applied: 1, skipped: 0, failed: 0 })
      }
      if (url.pathname.endsWith('/git/commit')) {
        staged = false
        return jsonResponse(200, { oid: 'def456', shortOid: 'def4560', subject: 'web commit', files: 1 })
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'missing' } })
    })
    vi.stubGlobal('fetch', fetchMock)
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

  async function render(activeSessionId: string | null = null): Promise<void> {
    await act(async () => {
      root.render(createElement(ChangesPanel, {
        identity,
        onOpenDiff: (_identity: WorktreeTabIdentity, _input: OpenDiffInput) => undefined,
        onOpenFile: () => undefined,
        onOpenHistory: () => undefined,
        activeSessionId,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  function button(label: string): HTMLButtonElement | undefined {
    return Array.from(document.querySelectorAll('button')).find(
      (element) => element.getAttribute('aria-label') === label,
    )
  }

  it('offers a Review entry that opens All changes', async () => {
    const onReviewAll = vi.fn()
    await act(async () => {
      root.render(createElement(ChangesPanel, {
        identity,
        onOpenDiff: (_identity: WorktreeTabIdentity, _input: OpenDiffInput) => undefined,
        onOpenFile: () => undefined,
        onOpenHistory: () => undefined,
        onReviewAll,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const review = Array.from(document.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === 'Review',
    )
    expect(review).toBeDefined()
    await act(async () => {
      review?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onReviewAll).toHaveBeenCalledWith(identity)
  })

  it('stages a path and commits the staged change', async () => {
    await render()
    expect(document.body.textContent).toContain('README.md')
    expect(document.body.textContent).toContain('Changes')

    await act(async () => {
      button('Stage README.md')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const stageCall = calls.find((call) => call.path.endsWith('/git/stage'))
    expect(stageCall?.body.targets).toEqual([
      { path: 'README.md', area: 'unstaged', status: 'modified' },
    ])
    expect(document.body.textContent).toContain('Staged')

    const message = document.querySelector('textarea[aria-label="Commit message"]') as HTMLTextAreaElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(message, 'web commit')
      message.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const commit = Array.from(document.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === 'Commit',
    )
    await act(async () => {
      commit?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const commitCall = calls.find((call) => call.path.endsWith('/git/commit'))
    expect(commitCall?.body.message).toBe('web commit')
  })

  it('shows the Notes shelf and file thread badge when review threads exist', async () => {
    reviewThreads = [{
      id: 'rvt_1',
      worktreeId: 'wt_1',
      filePath: 'README.md',
      side: 'new',
      line: 1,
      excerpt: 'hello',
      scope: 'unstaged',
      comments: [{ id: 'rvc_1', body: 'Tighten this sentence', createdAt: 1, updatedAt: 1 }],
      createdAt: 1,
      updatedAt: 1,
    }]
    await render('ses_1')
    expect(document.querySelector('[data-review-shelf]')).not.toBeNull()
    expect(document.body.textContent).toContain('Notes')
    expect(document.body.textContent).toContain('Tighten this sentence')
    const badge = document.querySelector('[data-review-thread-badge="README.md"]')
    expect(badge).not.toBeNull()
    expect(badge?.textContent).toContain('1')
  })

  it('generates a shaped commit message and opts into commit all', async () => {
    await render()
    const message = document.querySelector('textarea[aria-label="Commit message"]') as HTMLTextAreaElement
    expect(message.value).toBe('')
    const magic = button('Generate commit message')
    expect(magic?.disabled).toBe(false)
    await act(async () => {
      magic?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(message.value).toBe('docs: update README')
    const commitAll = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(commitAll.checked).toBe(true)
  })

  it('resizes the commit composer and resets with double-click', async () => {
    localStorage.removeItem('icode.web.scm.composerHeight')
    await render()
    const separator = document.querySelector<HTMLElement>(
      '[role="separator"][aria-label="Resize commit message area"]',
    )
    expect(separator).not.toBeNull()
    expect(separator?.getAttribute('aria-valuenow')).toBe('148')
    await act(async () => {
      separator?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(separator?.getAttribute('aria-valuenow')).toBe('164')
    expect(localStorage.getItem('icode.web.scm.composerHeight')).toBe('164')
    await act(async () => {
      separator?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(separator?.getAttribute('aria-valuenow')).toBe('148')
    expect(localStorage.getItem('icode.web.scm.composerHeight')).toBe('148')
    localStorage.removeItem('icode.web.scm.composerHeight')
  })

  it('paints the cached snapshot immediately while refreshing on remount', async () => {
    await render()
    expect(document.body.textContent).toContain('README.md')

    await act(async () => {
      root.unmount()
    })
    container.remove()

    let resolveStatus: (response: Response) => void = () => undefined
    const pendingStatus = new Promise<Response>((resolve) => {
      resolveStatus = resolve
    })
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/git/status')) return pendingStatus
      if (url.pathname.endsWith('/git/operationState')) {
        return jsonResponse(200, { operation: '' })
      }
      if (url.pathname.endsWith('/git/remotes')) {
        return jsonResponse(200, { remotes: [] })
      }
      if (url.pathname.endsWith('/review')) {
        return jsonResponse(200, { threads: reviewThreads, views: [] })
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'missing' } })
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    await act(async () => {
      root.render(createElement(ChangesPanel, {
        identity,
        onOpenDiff: (_identity: WorktreeTabIdentity, _input: OpenDiffInput) => undefined,
        onOpenFile: () => undefined,
        onOpenHistory: () => undefined,
      }))
    })
    expect(document.body.textContent).toContain('README.md')
    expect(document.body.querySelector('[aria-busy="true"]')).toBeNull()

    await act(async () => {
      resolveStatus(jsonResponse(200, {
        branch: 'refreshed',
        headOid: 'abc123',
        upstream: 'origin/refreshed',
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [README],
        untracked: [],
        conflicted: [],
        clean: false,
        statusLength: 1,
        revision: 'rev-2',
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(document.body.textContent).toContain('refreshed')
  })

  it('virtualizes long change lists', async () => {
    const entries = Array.from({ length: 240 }, (_, index) => ({
      path: `src/file-${String(index).padStart(3, '0')}.ts`,
      code: ' M',
      area: 'unstaged',
      status: 'modified',
      additions: 1,
      deletions: 1,
    }))
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/git/status')) {
        return jsonResponse(200, {
          branch: 'main',
          headOid: 'abc123',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: entries,
          untracked: [],
          conflicted: [],
          clean: false,
          statusLength: entries.length,
          revision: 'rev-long',
        })
      }
      if (url.pathname.endsWith('/git/operationState')) return jsonResponse(200, { operation: '' })
      if (url.pathname.endsWith('/git/remotes')) return jsonResponse(200, { remotes: [] })
      if (url.pathname.endsWith('/review')) return jsonResponse(200, { threads: [], views: [] })
      return jsonResponse(404, { error: { code: 'not_found', message: 'missing' } })
    })
    await render()
    const rows = document.querySelectorAll('[data-scm-row]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(80)
    expect(document.querySelector('[data-scm-group="unstaged"]')).not.toBeNull()
  })
})
