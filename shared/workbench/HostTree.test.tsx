import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hostsApi = vi.hoisted(() => ({
  listHosts: vi.fn(),
  listHostSessions: vi.fn(),
}))
const reposApi = vi.hoisted(() => ({
  listRepos: vi.fn(),
  renameRepo: vi.fn(),
  updateRepo: vi.fn(),
  removeRepo: vi.fn(),
}))
const branchesApi = vi.hoisted(() => ({ listBranches: vi.fn() }))
const worktreesApi = vi.hoisted(() => ({ listWorktrees: vi.fn() }))
const sessionsApi = vi.hoisted(() => ({ createSession: vi.fn(), listSessions: vi.fn() }))

vi.mock('@shared/client/api/hosts', () => hostsApi)
vi.mock('@shared/client/api/repos', () => reposApi)
vi.mock('@shared/client/api/branches', () => branchesApi)
vi.mock('@shared/client/api/worktrees', () => worktreesApi)
vi.mock('@shared/client/api/sessions', () => sessionsApi)
vi.mock('@shared/workbench/host-events-controller', () => ({
  HostEventsController: class {
    start(): void {}
    dispose(): void {}
  },
}))
vi.mock('@shared/chat/registry', () => ({ refreshHostChatSessions: () => undefined }))

import { HostTree } from './HostTree'
import { sessionKey, worktreeKey } from './tree-model'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  localStorage.clear()
})

describe('HostTree', () => {
  it('renders the empty fleet after loading hosts', async () => {
    hostsApi.listHosts.mockResolvedValue({ hosts: [] })
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [] })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: null,
        isAdmin: false,
        onSelect: () => undefined,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(container.textContent).toContain('No hosts enrolled')
    expect(hostsApi.listHosts).toHaveBeenCalled()
  })

  it('flattens a single host and renders its project row', async () => {
    hostsApi.listHosts.mockResolvedValue({
      hosts: [{
        id: 'hst_1', name: 'dev-wsl', online: true, platform: 'linux', arch: 'amd64',
        version: '0.60.3', revoked: false, lastSeenAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [] })
    reposApi.listRepos.mockResolvedValue({
      repositories: [{
        id: 'repo_1', path: '/home/me/icode', name: 'icode', defaultBranch: 'master',
        available: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    worktreesApi.listWorktrees.mockResolvedValue({
      worktrees: [{
        id: 'wt_1', repoId: 'repo_1', kind: 'primary', path: '/home/me/icode', branch: 'master',
        baseRef: 'master', baseOid: 'abc', state: 'ready', locked: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      truncated: false,
    })
    sessionsApi.listSessions.mockResolvedValue({ sessions: [], truncated: false })
    const onSelect = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: null,
        isAdmin: false,
        onSelect,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    expect(container.textContent).toContain('icode')
    expect(container.textContent).not.toContain('dev-wsl')
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'worktree' }))
  })

  it('opens Repository settings from the repo menu and applies changes across the tree', async () => {
    hostsApi.listHosts.mockResolvedValue({
      hosts: [{
        id: 'hst_1', name: 'dev-wsl', online: true, platform: 'linux', arch: 'amd64',
        version: '0.60.3', revoked: false, lastSeenAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [] })
    const baseRepo = {
      id: 'repo_1', path: '/home/me/icode', name: 'icode', defaultBranch: 'master',
      available: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    reposApi.listRepos.mockResolvedValue({ repositories: [baseRepo] })
    worktreesApi.listWorktrees.mockResolvedValue({
      worktrees: [{
        id: 'wt_1', repoId: 'repo_1', kind: 'primary', path: '/home/me/icode', branch: 'master',
        baseRef: 'master', baseOid: 'abc', state: 'ready', locked: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      truncated: false,
    })
    sessionsApi.listSessions.mockResolvedValue({ sessions: [], truncated: false })
    branchesApi.listBranches.mockReset()
    branchesApi.listBranches.mockResolvedValue([
      { name: 'master', fullName: 'refs/heads/master', oid: 'abc', head: true, local: true },
      { name: 'feature', fullName: 'refs/heads/feature', oid: 'abc', head: false, local: true },
    ])
    reposApi.updateRepo.mockReset()
    reposApi.updateRepo.mockImplementation(async (_hostId: string, _repoId: string, input: {
      name?: string; defaultBranch?: string
    }) => ({
      repo: {
        ...baseRepo,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      },
    }))
    const onSelectionChange = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: 'repo:hst_1:repo_1',
        isAdmin: false,
        onSelect: () => undefined,
        onSelectionChange,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })

    async function click(element: Element | null): Promise<void> {
      await act(async () => {
        element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    }

    function buttonByText(text: string): HTMLButtonElement | undefined {
      return [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((entry) => entry.textContent === text)
    }

    await click(document.querySelector('[aria-label="Actions for icode"]'))
    await click(buttonByText('Repository settings…'))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Repository settings')

    const nameInput = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    expect(nameInput).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(nameInput, 'renamed')
    await act(async () => {
      nameInput?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(document.querySelector('[role="dialog"] button[aria-haspopup="listbox"]'))
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((entry) => entry.textContent?.includes('feature'))
    await click(option ?? null)
    await click(buttonByText('Save'))

    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', {
      name: 'renamed',
      defaultBranch: 'feature',
    })
    expect(container.textContent).toContain('renamed')
    expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'repo',
      repo: expect.objectContaining({ name: 'renamed', defaultBranch: 'feature' }),
    }))

    await click(document.querySelector('[aria-label="Actions for renamed"]'))
    await click(buttonByText('New worktree…'))
    const baseRef = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[aria-haspopup="listbox"]',
    )
    expect(baseRef?.textContent).toContain('feature')
    expect(baseRef?.textContent).toContain('Default')
  })

  it('creates a shell terminal through the imperative API and selects it', async () => {
    hostsApi.listHosts.mockResolvedValue({
      hosts: [{
        id: 'hst_1', name: 'dev-wsl', online: true, platform: 'linux', arch: 'amd64',
        version: '0.60.3', revoked: false, lastSeenAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [] })
    reposApi.listRepos.mockResolvedValue({
      repositories: [{
        id: 'repo_1', path: '/home/me/icode', name: 'icode', defaultBranch: 'master',
        available: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    worktreesApi.listWorktrees.mockResolvedValue({
      worktrees: [{
        id: 'wt_1', repoId: 'repo_1', kind: 'primary', path: '/home/me/icode', branch: 'master',
        baseRef: 'master', baseOid: 'abc', state: 'ready', locked: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      truncated: false,
    })
    sessionsApi.listSessions.mockResolvedValue({ sessions: [], truncated: false })
    const createdSession = {
      id: 'ses_shell', worktreeId: 'wt_1', title: 'src', kind: 'terminal', harness: 'shell',
      providerId: '', cwd: 'src', state: 'live', exitCode: null, exitRequested: false,
      error: null, resumeAvailable: false, createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    sessionsApi.createSession.mockResolvedValue({ session: createdSession, warnings: null })
    const onSelect = vi.fn()
    const apiRef: { current: import('./HostTree').HostTreeApi | null } = { current: null }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: null,
        isAdmin: false,
        onSelect,
        apiRef,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    onSelect.mockClear()
    await act(async () => {
      await apiRef.current?.openTerminal(
        { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' },
        'src',
      )
    })
    expect(sessionsApi.createSession).toHaveBeenCalledWith('hst_1', 'wt_1', {
      harness: 'shell', cwd: 'src',
    })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'session',
      session: expect.objectContaining({ id: 'ses_shell' }),
    }))
  })

  it('renders repo → worktree → session hierarchy with guides, unified harness icons, and quiet stopped rows', async () => {
    hostsApi.listHosts.mockResolvedValue({
      hosts: [{
        id: 'hst_1', name: 'dev-wsl', online: true, platform: 'linux', arch: 'amd64',
        version: '0.60.3', revoked: false, lastSeenAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const stopped = {
      id: 'ses_stopped', worktreeId: 'wt_1', title: 'Review auth flow', kind: 'session',
      harness: 'shell', providerId: '', state: 'exited', exitCode: 0, exitRequested: true,
      error: null, resumeAvailable: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const working = {
      id: 'ses_live', worktreeId: 'wt_1', title: 'Fix sidebar overflow', kind: 'session',
      harness: 'claude', providerId: '', state: 'live', exitCode: null, exitRequested: false,
      error: null, resumeAvailable: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      activity: {
        state: 'working', toolName: 'Bash', unread: false, outcome: null, since: 1,
        source: 'hook', prompt: null, message: null, attentionKind: null, subagents: [],
      },
    }
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [stopped, working] })
    reposApi.listRepos.mockResolvedValue({
      repositories: [{
        id: 'repo_1', path: '/home/me/icode', name: 'icode', defaultBranch: 'master',
        available: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    worktreesApi.listWorktrees.mockResolvedValue({
      worktrees: [{
        id: 'wt_1', repoId: 'repo_1', kind: 'primary', path: '/home/me/icode', branch: 'master',
        baseRef: 'master', baseOid: 'abc', state: 'ready', locked: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      truncated: false,
    })
    sessionsApi.listSessions.mockResolvedValue({ sessions: [stopped, working], truncated: false })
    const onSelect = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: worktreeKey('hst_1', 'repo_1', 'wt_1'),
        isAdmin: false,
        onSelect,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })

    const repoRow = container.querySelector<HTMLElement>('[data-node-kind="repo"]')
    const worktreeRow = container.querySelector<HTMLElement>('[data-node-kind="worktree"]')
    const sessionRows = [...container.querySelectorAll<HTMLElement>('[data-node-kind="session"]')]
    expect(repoRow?.textContent).toContain('icode')
    expect(repoRow?.getAttribute('aria-label')).toBe('icode, master')
    expect(repoRow?.querySelector('.tree-repo-branch')?.textContent).toBe('master')
    expect(worktreeRow?.textContent).toContain('master')
    expect(worktreeRow?.getAttribute('aria-label')).toBe('master, 2 sessions · 1 running')
    expect(worktreeRow?.querySelector('.tree-primary-chip')?.textContent).toBe('Primary')
    expect(worktreeRow?.getAttribute('data-selected')).toBe('true')
    expect(sessionRows).toHaveLength(2)
    // Nested rows draw faint vertical guides for each ancestor level.
    expect(sessionRows[0]?.querySelectorAll('.tree-row-guide').length).toBe(2)
    // Unified harness tile for every session.
    expect(sessionRows.every((row) => row.querySelector('.harness-avatar') !== null)).toBe(true)
    // Working keeps a quiet dot + localized label; stopped prints no status word.
    const workingRow = sessionRows.find((row) => row.textContent?.includes('Fix sidebar overflow'))
    const stoppedRow = sessionRows.find((row) => row.textContent?.includes('Review auth flow'))
    expect(workingRow?.querySelector('.tree-node-meta')?.textContent).toContain('Working · Bash')
    expect(workingRow?.getAttribute('aria-label')).toBe('Fix sidebar overflow, Working · Bash')
    expect(stoppedRow?.querySelector('.tree-quiet-dot')?.getAttribute('aria-label')).toBe('Stopped')
    expect(stoppedRow?.getAttribute('aria-label')).toBe('Review auth flow, Stopped')
    expect(stoppedRow?.querySelector('.tree-node-meta')).toBeNull()
    expect(stoppedRow?.textContent).not.toContain('Stopped')

    // Selecting a session and collapsing a repo keep working.
    await act(async () => {
      stoppedRow?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'session',
      session: expect.objectContaining({ id: 'ses_stopped' }),
    }))
    await act(async () => {
      repoRow?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelectorAll('[data-node-kind="worktree"]')).toHaveLength(0)
    await act(async () => {
      repoRow?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelectorAll('[data-node-kind="worktree"]')).toHaveLength(1)
  })

  it('keeps repo badges and worktree state/no-sessions info in treeitem aria labels', async () => {
    hostsApi.listHosts.mockResolvedValue({
      hosts: [{
        id: 'hst_1', name: 'dev-wsl', online: true, platform: 'linux', arch: 'amd64',
        version: '0.60.3', revoked: false, lastSeenAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    hostsApi.listHostSessions.mockResolvedValue({ sessions: [] })
    reposApi.listRepos.mockResolvedValue({
      repositories: [{
        id: 'repo_1', path: '/home/me/sandbox', name: 'sandbox', defaultBranch: 'main',
        available: false,
        preparation: { state: 'preparing', phase: 'clone', detail: '', attempts: 1 },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    worktreesApi.listWorktrees.mockResolvedValue({
      worktrees: [{
        id: 'wt_1', repoId: 'repo_1', kind: 'managed', path: '/home/me/wt', branch: 'feature/x',
        baseRef: 'main', baseOid: 'abc', state: 'creating', locked: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      truncated: false,
    })
    sessionsApi.listSessions.mockResolvedValue({ sessions: [], truncated: false })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(HostTree, {
        selectedKey: null,
        isAdmin: false,
        onSelect: () => undefined,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })

    const repoRow = container.querySelector<HTMLElement>('[data-node-kind="repo"]')
    const worktreeRow = container.querySelector<HTMLElement>('[data-node-kind="worktree"]')
    expect(repoRow?.getAttribute('aria-label')).toBe('sandbox, main, Preparing, Unavailable')
    expect(repoRow?.textContent).toContain('Preparing')
    expect(repoRow?.textContent).toContain('Unavailable')
    expect(worktreeRow?.getAttribute('aria-label')).toBe('feature/x, Creating, No sessions')
    expect(worktreeRow?.textContent).toContain('No sessions')
  })
})
