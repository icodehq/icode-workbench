import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hostsApi = vi.hoisted(() => ({
  listHosts: vi.fn(),
  listHostSessions: vi.fn(),
}))
const reposApi = vi.hoisted(() => ({ listRepos: vi.fn() }))
const worktreesApi = vi.hoisted(() => ({ listWorktrees: vi.fn() }))
const sessionsApi = vi.hoisted(() => ({ createSession: vi.fn(), listSessions: vi.fn() }))

vi.mock('@shared/client/api/hosts', () => hostsApi)
vi.mock('@shared/client/api/repos', () => reposApi)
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
