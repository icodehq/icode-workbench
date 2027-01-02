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

})
