import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryPanel } from '@shared/workbench/files/HistoryPanel'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const identity: WorktreeTabIdentity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }
const COMMIT = {
  oid: 'c0ffee0000000000000000000000000000000000',
  shortOid: 'c0ffee00',
  parents: ['parent0000000000000000000000000000000000'],
  author: 'Ada',
  authoredAt: 1_700_000_000,
  refs: ['HEAD -> main'],
  subject: 'Initial commit',
}

describe('HistoryPanel', () => {
  let container: HTMLDivElement
  let root: Root
  let calls: Array<{ path: string; body: Record<string, unknown> }>
  let opened: OpenDiffInput[]

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    calls = []
    opened = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local')
      const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>
      calls.push({ path: url.pathname, body })
      if (url.pathname.endsWith('/git/log')) {
        return jsonResponse(200, {
          branch: 'main',
          headOid: COMMIT.oid,
          ahead: 1,
          behind: 0,
          commits: [COMMIT],
          hasMore: false,
          nextSkip: 1,
        })
      }
      if (url.pathname.endsWith('/git/commitDetail')) {
        return jsonResponse(200, {
          oid: COMMIT.oid,
          shortOid: COMMIT.shortOid,
          parents: COMMIT.parents,
          author: COMMIT.author,
          authoredAt: COMMIT.authoredAt,
          subject: COMMIT.subject,
          parentOid: 'parent0000000000000000000000000000000000',
          files: [{ path: 'README.md', status: 'modified', additions: 1, deletions: 1 }],
          additions: 1,
          deletions: 1,
          truncated: false,
        })
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'missing' } })
    }))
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

  async function render(element = createElement(HistoryPanel, {
    identity,
    baseOid: 'base000000000000000000000000000000000000',
    baseRef: 'main~1',
    onOpenDiff: (_identity: WorktreeTabIdentity, input: OpenDiffInput) => opened.push(input),
  })) {
    await act(async () => {
      root.render(element)
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  function button(label: string): HTMLButtonElement | undefined {
    return Array.from(document.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    )
  }

  it('lists commits, filters by path, and opens a commit diff', async () => {
    await render()
    expect(document.body.textContent).toContain('Initial commit')
    expect(document.body.textContent).toContain('HEAD -> main')
    expect(calls.at(-1)?.body.path).toBeUndefined()

    const filter = document.querySelector('input[placeholder="Filter path…"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(filter, 'README.md')
      filter.dispatchEvent(new Event('input', { bubbles: true }))
      filter.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(calls.at(-1)?.path.endsWith('/git/log')).toBe(true)
    expect(calls.at(-1)?.body.path).toBe('README.md')

    const row = document.querySelector('[data-history-commit]') as HTMLButtonElement
    await act(async () => {
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(document.body.textContent).toContain('README.md')
    expect(document.body.textContent).toContain('1 files')
    const diffButton = document.body.querySelector('[title="Open diff for README.md"]')
    expect(diffButton).not.toBeNull()
    await act(async () => {
      diffButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(opened[0]).toMatchObject({
      from: 'parent0000000000000000000000000000000000',
      to: COMMIT.oid,
      path: 'README.md',
      revisionLabel: COMMIT.shortOid,
    })
  })

  it('switches to the session-base range', async () => {
    await render()
    await act(async () => {
      button('Session')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(calls.at(-1)?.path.endsWith('/git/log')).toBe(true)
    expect(calls.at(-1)?.body.ref).toBe('base000000000000000000000000000000000000..HEAD')
  })

  it('windows long commit lists', async () => {
    const commits = Array.from({ length: 120 }, (_, index) => ({
      ...COMMIT,
      oid: `c${String(index).padStart(39, '0')}`,
      shortOid: `c${String(index).padStart(7, '0')}`,
      subject: `Commit ${String(index)}`,
    }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/git/log')) {
        return jsonResponse(200, {
          branch: 'main',
          headOid: commits[0]?.oid ?? '',
          ahead: 0,
          behind: 0,
          commits,
          hasMore: false,
          nextSkip: commits.length,
        })
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'missing' } })
    }))
    await render()
    const rows = document.querySelectorAll('[data-history-commit]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(40)
    expect(document.body.textContent).toContain('Commit 0')
  })
})
