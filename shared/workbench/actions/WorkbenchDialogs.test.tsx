import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BranchInfo } from '@shared/client/api/branches'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'

const branchApi = vi.hoisted(() => ({ listBranches: vi.fn() }))
const reposApi = vi.hoisted(() => ({
  renameRepo: vi.fn(),
  updateRepo: vi.fn(),
  removeRepo: vi.fn(),
}))

vi.mock('@shared/client/api/branches', () => branchApi)
vi.mock('@shared/client/api/repos', () => reposApi)

import { WorkbenchDialogs } from './WorkbenchDialogs'
import type { WorkbenchDialog, WorkbenchDialogCallbacks } from './dialog-types'

const host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1.0.0',
  revoked: false,
  lastSeenAt: null,
} as Host

const repo: Repo = {
  id: 'repo_1',
  name: 'atlas',
  path: '/srv/atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const branches: BranchInfo[] = [
  { name: 'main', fullName: 'refs/heads/main', oid: 'abc', head: true, local: true },
  { name: 'feature', fullName: 'refs/heads/feature', oid: 'abc', head: false, local: true },
]

function callbacks(): WorkbenchDialogCallbacks {
  return {
    onClose: vi.fn(),
    onOpenFolder: vi.fn(),
    onRepositoryUpserted: vi.fn(),
    onWorktreeCreated: vi.fn(),
    onSessionCreated: vi.fn(),
    onHostRenamed: vi.fn(),
    onRepoRenamed: vi.fn(),
    onRepoUpdated: vi.fn(),
    onSessionRenamed: vi.fn(),
    onRepositoryRemoved: vi.fn(),
    onWorktreeRemoved: vi.fn(),
    onHostRevoked: vi.fn(),
  }
}

describe('WorkbenchDialogs repository flows', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    branchApi.listBranches.mockReset()
    branchApi.listBranches.mockResolvedValue(branches)
    reposApi.renameRepo.mockReset()
    reposApi.updateRepo.mockReset()
    reposApi.updateRepo.mockImplementation(async (_hostId: string, _repoId: string, input: {
      name?: string; defaultBranch?: string
    }) => ({
      repo: {
        ...repo,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      },
    }))
    reposApi.removeRepo.mockReset()
    reposApi.removeRepo.mockResolvedValue({ repoId: repo.id })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.style.overflow = ''
    vi.clearAllMocks()
  })

  async function flush(): Promise<void> {
    await act(async () => {
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  async function render(dialog: WorkbenchDialog, cb = callbacks()) {
    await act(async () => {
      root.render(createElement(WorkbenchDialogs, { dialog, isAdmin: false, callbacks: cb }))
    })
    await flush()
    return cb
  }

  function input(): HTMLInputElement {
    const element = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  async function type(inputElement: HTMLInputElement, value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(inputElement, value)
    await act(async () => {
      inputElement.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }

  async function submit(): Promise<void> {
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')
    expect(form).not.toBeNull()
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
  }

  function buttonByText(text: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent === text)
  }

  async function click(element: Element | null | undefined): Promise<void> {
    await act(async () => {
      element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
  }

  it('reports repository settings saves through onRepoUpdated', async () => {
    const cb = await render({ kind: 'repository-settings', host, repo })
    await type(input(), 'renamed')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(cb.onRepoUpdated).toHaveBeenCalledWith(host, expect.objectContaining({ name: 'renamed' }))
    expect(cb.onClose).toHaveBeenCalled()
  })

  it('keeps the Rename repository shortcut flow', async () => {
    reposApi.renameRepo.mockResolvedValue({ repo: { ...repo, name: 'renamed' } })
    const cb = await render({ kind: 'rename-repo', host, repo })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Rename repository')
    await type(input(), 'renamed')
    await submit()
    expect(reposApi.renameRepo).toHaveBeenCalledWith('hst_1', 'repo_1', 'renamed')
    expect(cb.onRepoRenamed).toHaveBeenCalledWith(host, expect.objectContaining({ name: 'renamed' }))
    expect(cb.onClose).toHaveBeenCalled()
  })

  it('uses the existing removal flow from Repository settings', async () => {
    const cb = await render({ kind: 'repository-settings', host, repo })
    await click(buttonByText('Remove repository…'))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Remove atlas?')
    await click(buttonByText('Remove repository'))
    expect(reposApi.removeRepo).toHaveBeenCalledWith('hst_1', 'repo_1')
    expect(cb.onRepositoryRemoved).toHaveBeenCalledWith(host, repo)
    expect(cb.onClose).toHaveBeenCalled()
  })
})
