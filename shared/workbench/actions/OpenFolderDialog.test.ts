import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { createRepo, inspectRepo } from '@shared/client/api/repos'
import { OpenFolderDialog } from '@shared/workbench/actions/OpenFolderDialog'

vi.mock('@shared/client/api/repos', () => ({
  browseDirectories: vi.fn(),
  createRepo: vi.fn(),
  inspectRepo: vi.fn(),
  listRepos: vi.fn(),
}))

const host: Host = {
  id: 'host_1',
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
  path: '/home/u/project',
  name: 'project',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

describe('OpenFolderDialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    vi.mocked(inspectRepo).mockReset()
    vi.mocked(createRepo).mockReset()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.style.overflow = ''
  })

  async function render(onRepositoryChanged = vi.fn(), onClose = vi.fn()) {
    await act(async () => {
      root.render(createElement(OpenFolderDialog, {
        open: true,
        host,
        onClose,
        onRepositoryChanged,
      }))
    })
    return { onRepositoryChanged, onClose }
  }

  async function setPath(value: string) {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] form input')
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    await act(async () => {
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function submit() {
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')
    expect(form).not.toBeNull()
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  it('inspects a folder, then registers a repository', async () => {
    vi.mocked(inspectRepo).mockResolvedValue({
      kind: 'repository',
      path: '/home/u/project',
      root: '/home/u/project',
      currentBranch: 'main',
      hasCommit: true,
      detached: false,
      identity: { configured: true, name: 'A', email: 'a@example.com' },
      canInitialize: false,
    })
    vi.mocked(createRepo).mockResolvedValue({ repo })
    const { onRepositoryChanged, onClose } = await render()

    await setPath('/home/u/project')
    await submit()
    expect(inspectRepo).toHaveBeenCalledWith('host_1', '/home/u/project')
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Git repository')
    })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Ready to add')

    await submit()
    expect(createRepo).toHaveBeenCalledWith('host_1', {
      path: '/home/u/project',
      defaultBranch: 'main',
    })
    expect(onRepositoryChanged).toHaveBeenCalledWith(host, repo)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows why a parent folder cannot be added', async () => {
    vi.mocked(inspectRepo).mockResolvedValue({
      kind: 'parent',
      path: '/home/u',
      root: '',
      currentBranch: '',
      hasCommit: false,
      detached: false,
      repositories: [{ path: '/home/u/child', displayName: 'child' }],
      identity: { configured: false, name: '', email: '' },
      canInitialize: false,
      blockedReason: 'This folder contains Git repositories. Choose one of them instead.',
    })
    await render()
    await setPath('/home/u')
    await submit()

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Contains Git repositories')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('child')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Choose one of them instead.')
  })

  it('requires an identity before initializing a plain folder', async () => {
    vi.mocked(inspectRepo).mockResolvedValue({
      kind: 'gitless',
      path: '/home/u/plain',
      root: '',
      currentBranch: '',
      hasCommit: false,
      detached: false,
      identity: { configured: false, name: '', email: '' },
      canInitialize: true,
    })
    await render()
    await setPath('/home/u/plain')
    await submit()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Author name')

    await submit()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Enter an author name and email')
  })
})
