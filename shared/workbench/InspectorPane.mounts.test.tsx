import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { InspectorPane, type InspectorMode } from '@shared/workbench/InspectorPane'

const mounts = vi.hoisted(() => ({ files: 0, changes: 0, history: 0, search: 0 }))

function panelMock(label: string, key: keyof typeof mounts, extraProps: string[] = []) {
  return async () => {
    const React = await import('react')
    return {
      [label]: (props: Record<string, unknown>) => {
        React.useEffect(() => {
          mounts[key] += 1
        }, [])
        const data: Record<string, string> = { 'data-testid': `mock-${key}` }
        for (const prop of extraProps) data[`data-${prop}`] = String(props[prop])
        return React.createElement('div', data, `${label} panel`)
      },
    }
  }
}

vi.mock('./files/FileTree', panelMock('FileTree', 'files', ['visible']))
vi.mock('./files/SearchPanel', panelMock('SearchPanel', 'search'))
vi.mock('./scm/ChangesPanel', panelMock('ChangesPanel', 'changes'))
vi.mock('./files/HistoryPanel', panelMock('HistoryPanel', 'history'))

const host: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/src/atlas',
  name: 'atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function worktree(id: string): Worktree {
  return {
    id,
    repoId: 'repo_1',
    kind: 'managed',
    path: `/src/atlas-${id}`,
    branch: `feature/${id}`,
    baseRef: 'main',
    baseOid: 'abcdef1234567890',
    state: 'ready',
    locked: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mounts.files = 0
  mounts.changes = 0
  mounts.history = 0
  mounts.search = 0
  localStorage.clear()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.unstubAllGlobals()
})

function Harness({
  initialMode = 'changes',
}: {
  initialMode?: InspectorMode
}) {
  const [mode, setMode] = useState<InspectorMode>(initialMode)
  const [worktreeId, setWorktreeId] = useState('wt_a')
  return (
    <div>
      <button data-action="wt-b" onClick={() => setWorktreeId('wt_b')}>B</button>
      <button data-action="search" onClick={() => setMode('search')}>S</button>
      <InspectorPane
        selection={{ kind: 'worktree', host, repo, worktree: worktree(worktreeId) }}
        providers={[]}
        mode={mode}
        onModeChange={setMode}
        onOpenFile={() => undefined}
        onOpenDiff={() => undefined}
        onClose={() => undefined}
      />
    </div>
  )
}

async function renderHarness(initialMode: InspectorMode = 'changes'): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(Harness, { initialMode }))
  })
  return container
}

describe('InspectorPane panel lifecycles', () => {
  it('mounts panels lazily and keeps visited tabs alive across tab switches', async () => {
    const view = await renderHarness()
    const tabs = [...view.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]')]
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Changes', 'Files', 'History'])
    expect(mounts).toEqual({ files: 0, changes: 1, history: 0, search: 0 })

    await act(async () => { tabs[1]?.click() })
    expect(mounts).toEqual({ files: 1, changes: 1, history: 0, search: 0 })
    expect(view.querySelector('[data-testid="mock-files"]')?.getAttribute('data-visible')).toBe('true')

    await act(async () => { tabs[0]?.click() })
    expect(mounts).toEqual({ files: 1, changes: 1, history: 0, search: 0 })
    const changesPane = view.querySelector('[data-testid="mock-changes"]')?.parentElement
    expect(changesPane?.getAttribute('data-active')).toBe('true')
    expect(view.querySelector('[data-testid="mock-files"]')?.parentElement?.className).toContain('hidden')
    expect(view.querySelector('[data-testid="mock-files"]')?.getAttribute('data-visible')).toBe('false')

    await act(async () => {
      view.querySelector<HTMLButtonElement>('[data-action="search"]')?.click()
    })
    expect(mounts).toEqual({ files: 1, changes: 1, history: 0, search: 1 })
    await act(async () => { tabs[1]?.click() })
    await act(async () => {
      view.querySelector<HTMLButtonElement>('[data-action="search"]')?.click()
    })
    // Search stays mounted while hidden; returning never remounts or refetches.
    expect(mounts).toEqual({ files: 1, changes: 1, history: 0, search: 1 })

    await act(async () => { tabs[2]?.click() })
    expect(mounts).toEqual({ files: 1, changes: 1, history: 1, search: 1 })
  })

  it('resets mounted panels on worktree switch and loads only the active tab', async () => {
    const view = await renderHarness()
    const tabs = [...view.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]')]
    await act(async () => { tabs[1]?.click() })
    await act(async () => { tabs[2]?.click() })
    expect(mounts).toEqual({ files: 1, changes: 1, history: 1, search: 0 })

    await act(async () => {
      view.querySelector<HTMLButtonElement>('[data-action="wt-b"]')?.click()
    })
    // Only the active History panel mounts for the new worktree.
    expect(mounts).toEqual({ files: 1, changes: 1, history: 2, search: 0 })
    expect(view.querySelector('[data-testid="mock-files"]')).toBeNull()
    expect(view.querySelector('[data-testid="mock-changes"]')).toBeNull()

    await act(async () => { tabs[1]?.click() })
    expect(mounts).toEqual({ files: 2, changes: 1, history: 2, search: 0 })
  })

  it('mounts the search panel directly when search mode is active', async () => {
    const view = await renderHarness('search')
    expect(mounts.search).toBe(1)
    expect(view.querySelector('[data-testid="mock-search"]')).not.toBeNull()
  })
})

describe('InspectorPane width', () => {
  it('uses a wider default at 2K and honours stored widths', async () => {
    const original = window.matchMedia
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('1920'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }))
    localStorage.clear()
    await renderHarness('context')
    const separator = () => container?.querySelector<HTMLElement>('[role="separator"]')
    expect(separator()?.getAttribute('aria-valuenow')).toBe('384')
    expect(separator()?.getAttribute('aria-valuemax')).toBe('512')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    localStorage.setItem('icode.web.inspectorWidth', '450')
    await renderHarness('context')
    expect(separator()?.getAttribute('aria-valuenow')).toBe('450')
    vi.stubGlobal('matchMedia', original)
  })
})
