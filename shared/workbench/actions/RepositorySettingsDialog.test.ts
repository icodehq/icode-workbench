import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { BranchInfo } from '@shared/client/api/branches'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'

const branchApi = vi.hoisted(() => ({ listBranches: vi.fn() }))
const reposApi = vi.hoisted(() => ({ updateRepo: vi.fn(), removeRepo: vi.fn() }))

vi.mock('@shared/client/api/branches', () => branchApi)
vi.mock('@shared/client/api/repos', () => reposApi)

import { RepositorySettingsDialog } from './RepositorySettingsDialog'

function branch(name: string, local: boolean): BranchInfo {
  return {
    name,
    fullName: local ? `refs/heads/${name}` : `refs/remotes/${name}`,
    oid: 'abc',
    head: false,
    local,
  }
}

const branches: BranchInfo[] = [
  branch('main', true),
  branch('feature', true),
  branch('origin/release', false),
]

const host = { id: 'hst_1', name: 'dev' } as Host
const repo = {
  id: 'repo_1',
  name: 'atlas',
  path: '/srv/atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
} as Repo

describe('RepositorySettingsDialog', () => {
  let container: HTMLDivElement
  let root: Root
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    branchApi.listBranches.mockReset()
    branchApi.listBranches.mockResolvedValue(branches)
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
    writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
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

  async function render(props: {
    repo?: Repo
    onSaved?: (repo: Repo) => void
    onRemoved?: (host: Host, repo: Repo) => void
    onClose?: () => void
  } = {}) {
    const onSaved = props.onSaved ?? vi.fn()
    const onRemoved = props.onRemoved ?? vi.fn()
    const onClose = props.onClose ?? vi.fn()
    await act(async () => {
      root.render(createElement(RepositorySettingsDialog, {
        open: true,
        host,
        repo: props.repo ?? repo,
        onSaved,
        onRemoved,
        onClose,
      }))
    })
    await flush()
    return { onSaved, onRemoved, onClose }
  }

  function dialog(): HTMLElement {
    const element = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(element).not.toBeNull()
    return element as HTMLElement
  }

  function nameInput(): HTMLInputElement {
    const element = dialog().querySelector<HTMLInputElement>('input')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  function combobox(): HTMLButtonElement {
    const element = dialog().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')
    expect(element).not.toBeNull()
    return element as HTMLButtonElement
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

  async function type(input: HTMLInputElement, value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    await act(async () => {
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }

  async function submit(): Promise<void> {
    const form = dialog().querySelector<HTMLFormElement>('form')
    expect(form).not.toBeNull()
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush()
  }

  async function chooseBranch(name: string): Promise<void> {
    await click(combobox())
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((entry) => entry.textContent?.includes(name))
    expect(option).toBeDefined()
    await click(option)
  }

  it('shows General fields, loads branches with remotes, and copies the path', async () => {
    await render()

    expect(branchApi.listBranches).toHaveBeenCalledWith('hst_1', 'repo_1', { includeRemotes: true })
    const text = dialog().textContent ?? ''
    expect(text).toContain('Repository settings')
    expect(text).toContain('General')
    expect(text).toContain('Name')
    expect(text).toContain('Path')
    expect(text).toContain('/srv/atlas')
    expect(text).toContain('Host')
    expect(text).toContain('dev')
    expect(text).toContain('Default branch')
    expect(text).toContain('Danger')
    expect(nameInput().value).toBe('atlas')
    expect(combobox().textContent).toContain('main')
    expect(combobox().textContent).toContain('Default')

    await click(dialog().querySelector('[aria-label="Copy path"]'))
    expect(writeText).toHaveBeenCalledWith('/srv/atlas')
  })

  it('saves only the changed name and reports the saved repository', async () => {
    const { onSaved, onClose } = await render()

    await type(nameInput(), '  renamed  ')
    await submit()

    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'renamed' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('saves only the changed default branch', async () => {
    const { onSaved, onClose } = await render()

    await chooseBranch('feature')
    await submit()

    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { defaultBranch: 'feature' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      name: 'atlas',
      defaultBranch: 'feature',
    }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends both changed fields together', async () => {
    await render()

    await type(nameInput(), 'renamed')
    await chooseBranch('origin/release')
    await submit()

    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', {
      name: 'renamed',
      defaultBranch: 'origin/release',
    })
  })

  it('closes without a request when nothing changed', async () => {
    const { onSaved, onClose } = await render()
    await submit()
    expect(reposApi.updateRepo).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('validates the name before saving', async () => {
    await render()
    await type(nameInput(), '   ')
    await submit()
    expect(reposApi.updateRepo).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('Repository name is required.')
  })

  it('saves name-only when the repository has no branches', async () => {
    branchApi.listBranches.mockResolvedValue([])
    const { onSaved, onClose } = await render()
    await type(nameInput(), 'renamed')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'renamed' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes without a request when nothing changed and no branch is selected', async () => {
    branchApi.listBranches.mockResolvedValue([])
    const { onSaved, onClose } = await render()
    await submit()
    expect(reposApi.updateRepo).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(dialog().textContent).not.toContain('Choose a default branch.')
  })

  it('saves name-only while branches are still loading', async () => {
    let resolveBranches: ((value: BranchInfo[]) => void) | null = null
    branchApi.listBranches.mockReturnValueOnce(new Promise<BranchInfo[]>((resolve) => {
      resolveBranches = resolve
    }))
    const { onSaved, onClose } = await render()
    await type(nameInput(), 'renamed')
    const save = buttonByText('Save')
    expect(save?.disabled).toBe(false)
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'renamed' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolveBranches?.(branches)
    })
    await flush()
  })

  it('saves name-only when branch loading fails', async () => {
    branchApi.listBranches.mockRejectedValue(
      new ApiError(503, 'host_offline', 'host is offline'),
    )
    const { onSaved, onClose } = await render()
    expect(dialog().textContent).toContain('Unable to load branches.')
    await type(nameInput(), 'renamed')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'renamed' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not rewrite a stale default branch on a name-only save', async () => {
    const staleRepo = { ...repo, defaultBranch: 'gone' }
    branchApi.listBranches.mockResolvedValue([branch('main', true), branch('feature', true)])
    reposApi.updateRepo.mockImplementation(async (_hostId: string, _repoId: string, input: {
      name?: string; defaultBranch?: string
    }) => ({
      repo: {
        ...staleRepo,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      },
    }))
    const { onSaved, onClose } = await render({ repo: staleRepo })
    expect(dialog().textContent)
      .toContain('The current default branch was not found in the branch list.')
    await type(nameInput(), 'renamed')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      name: 'renamed',
      defaultBranch: 'gone',
    }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends defaultBranch when the user picks a branch over a stale default', async () => {
    const staleRepo = { ...repo, defaultBranch: 'gone' }
    branchApi.listBranches.mockResolvedValue([branch('main', true), branch('feature', true)])
    reposApi.updateRepo.mockImplementation(async (_hostId: string, _repoId: string, input: {
      name?: string; defaultBranch?: string
    }) => ({
      repo: {
        ...staleRepo,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      },
    }))
    const { onSaved, onClose } = await render({ repo: staleRepo })
    expect(dialog().textContent)
      .toContain('The current default branch was not found in the branch list.')
    await chooseBranch('feature')
    expect(dialog().textContent)
      .not.toContain('The current default branch was not found in the branch list.')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', {
      defaultBranch: 'feature',
    })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ defaultBranch: 'feature' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not normalize a bare remote default branch on a name-only save', async () => {
    const bareRemoteRepo = { ...repo, defaultBranch: 'release' }
    branchApi.listBranches.mockResolvedValue([branch('origin/release', false)])
    reposApi.updateRepo.mockImplementation(async (_hostId: string, _repoId: string, input: {
      name?: string; defaultBranch?: string
    }) => ({
      repo: {
        ...bareRemoteRepo,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
      },
    }))
    const { onSaved, onClose } = await render({ repo: bareRemoteRepo })
    expect(combobox().textContent).toContain('origin/release')
    expect(dialog().textContent)
      .toContain('The current default branch was not found in the branch list.')
    await type(nameInput(), 'renamed')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenCalledWith('hst_1', 'repo_1', { name: 'renamed' })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
      name: 'renamed',
      defaultBranch: 'release',
    }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('treats an unchanged bare remote default as a no-op', async () => {
    const bareRemoteRepo = { ...repo, defaultBranch: 'release' }
    branchApi.listBranches.mockResolvedValue([branch('origin/release', false)])
    const { onSaved, onClose } = await render({ repo: bareRemoteRepo })
    await submit()
    expect(reposApi.updateRepo).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not send defaultBranch when the current valid default is reselected', async () => {
    const { onSaved, onClose } = await render()
    await chooseBranch('main')
    await submit()
    expect(reposApi.updateRepo).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('retries branch loading after an error', async () => {
    branchApi.listBranches
      .mockRejectedValueOnce(new ApiError(503, 'host_offline', 'host is offline'))
      .mockResolvedValueOnce(branches)
    await render()

    expect(dialog().textContent).toContain('Unable to load branches.')
    expect(dialog().textContent).toContain('host is offline')

    await click(buttonByText('Retry'))

    expect(branchApi.listBranches).toHaveBeenCalledTimes(2)
    expect(combobox().textContent).toContain('main')
  })

  it('shows the API error and stays open when saving fails', async () => {
    reposApi.updateRepo.mockRejectedValueOnce(
      new ApiError(400, 'branch_not_found', 'branch not found'),
    )
    const { onSaved, onClose } = await render()
    await type(nameInput(), 'renamed')
    await submit()

    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('branch not found')
  })

  it('reloads branches after branch_not_found and lets the user choose a new branch', async () => {
    branchApi.listBranches.mockReset()
    branchApi.listBranches
      .mockResolvedValueOnce([branch('main', true), branch('feature', true)])
      .mockResolvedValueOnce([branch('main', true), branch('release', true)])
    reposApi.updateRepo.mockRejectedValueOnce(
      new ApiError(400, 'branch_not_found', 'branch not found'),
    )
    const { onSaved, onClose } = await render()
    await chooseBranch('feature')
    await submit()

    expect(branchApi.listBranches).toHaveBeenCalledTimes(2)
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('branch not found')
    await flush()

    await chooseBranch('release')
    await submit()
    expect(reposApi.updateRepo).toHaveBeenNthCalledWith(2, 'hst_1', 'repo_1', {
      defaultBranch: 'release',
    })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ defaultBranch: 'release' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not report success when the response ignores the default branch change', async () => {
    reposApi.updateRepo.mockResolvedValueOnce({ repo })
    const { onSaved, onClose } = await render()
    await chooseBranch('feature')
    await submit()

    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('The host did not apply the default branch change.')
  })

  it('shows a loading state while saving', async () => {
    let resolveUpdate: ((value: { repo: Repo }) => void) | null = null
    reposApi.updateRepo.mockImplementationOnce(() => new Promise((resolve) => {
      resolveUpdate = resolve
    }))
    await render()
    await type(nameInput(), 'renamed')
    await submit()

    const save = buttonByText('Save')
    expect(save).toBeDefined()
    expect(save?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveUpdate?.({ repo: { ...repo, name: 'renamed' } })
    })
    await flush()
    expect(reposApi.updateRepo).toHaveBeenCalledTimes(1)
  })

  it('opens the existing remove flow, keeps cancel, and removes on confirm', async () => {
    const { onRemoved, onClose } = await render()

    await click(buttonByText('Remove repository…'))
    expect(dialog().textContent).toContain('Remove atlas?')
    expect(dialog().textContent).toContain('iCode forgets this repository')

    await click(buttonByText('Cancel'))
    expect(dialog().textContent).toContain('Repository settings')

    await click(buttonByText('Remove repository…'))
    await click(buttonByText('Remove repository'))

    expect(reposApi.removeRepo).toHaveBeenCalledWith('hst_1', 'repo_1')
    expect(onRemoved).toHaveBeenCalledWith(host, repo)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows removal errors in the existing flow', async () => {
    reposApi.removeRepo.mockRejectedValueOnce(
      new ApiError(409, 'repo_has_sessions', 'repository still has sessions'),
    )
    await render()
    await click(buttonByText('Remove repository…'))
    await click(buttonByText('Remove repository'))
    expect(dialog().textContent).toContain('repository still has sessions')
    expect(dialog().textContent).toContain('Remove atlas?')
  })
})
