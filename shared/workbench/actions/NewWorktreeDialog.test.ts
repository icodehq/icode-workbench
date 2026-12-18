import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { BranchInfo } from '@shared/client/api/branches'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'

const branchApi = vi.hoisted(() => ({ listBranches: vi.fn() }))
const worktreeApi = vi.hoisted(() => ({ createWorktree: vi.fn() }))

vi.mock('@shared/client/api/branches', () => branchApi)
vi.mock('@shared/client/api/worktrees', () => worktreeApi)

import { NewWorktreeDialog } from './NewWorktreeDialog'

function branch(name: string, local: boolean, extra: Partial<BranchInfo> = {}): BranchInfo {
  return {
    name,
    fullName: local ? `refs/heads/${name}` : `refs/remotes/${name}`,
    oid: 'abc',
    head: false,
    local,
    ...extra,
  }
}

const branches: BranchInfo[] = [
  branch('feature', true),
  branch('master', true, { head: true }),
  branch('origin/main', false),
  branch('origin/feature/voice', false),
]

const host = { id: 'hst_1', name: 'host' } as Host
const repo = {
  id: 'repo_1',
  name: 'iCode',
  path: '/repo',
  defaultBranch: 'master',
} as Repo

describe('NewWorktreeDialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    branchApi.listBranches.mockReset()
    branchApi.listBranches.mockResolvedValue(branches)
    worktreeApi.createWorktree.mockReset()
    worktreeApi.createWorktree.mockResolvedValue({
      worktree: { id: 'wt_2', branch: 'feature', baseRef: 'refs/remotes/origin/feature/voice' },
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

  async function render(onCreated = vi.fn(), onClose = vi.fn()) {
    await act(async () => {
      root.render(createElement(NewWorktreeDialog, {
        open: true,
        host,
        repo,
        onClose,
        onCreated,
      }))
    })
    await flush()
    return { onCreated, onClose }
  }

  function combobox(): HTMLButtonElement {
    const element = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[aria-haspopup="listbox"]',
    )
    expect(element).not.toBeNull()
    return element as HTMLButtonElement
  }

  async function click(element: Element | null): Promise<void> {
    await act(async () => {
      element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
  }

  async function type(input: HTMLInputElement | null, value: string): Promise<void> {
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    await act(async () => {
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
  }

  async function keydown(element: Element | null, key: string): Promise<void> {
    await act(async () => {
      element?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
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

  function createButton(): HTMLButtonElement {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent === 'Create worktree')
    expect(button).toBeDefined()
    return button as HTMLButtonElement
  }

  it('loads local and remote branches, preselects the default, and submits it', async () => {
    const { onCreated, onClose } = await render()

    expect(branchApi.listBranches).toHaveBeenCalledWith('hst_1', 'repo_1', { includeRemotes: true })
    expect(combobox().textContent).toContain('master')
    expect(combobox().textContent).toContain('Default')
    expect(document.querySelector('[role="dialog"]')?.textContent)
      .toContain('The new worktree branch starts from master.')

    await submit()

    expect(worktreeApi.createWorktree).toHaveBeenCalledWith('hst_1', 'repo_1', { baseRef: 'master' })
    expect(onCreated).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('searches and chooses a remote branch with the keyboard', async () => {
    await render()
    await click(combobox())

    expect(document.querySelector('[role="listbox"]')?.textContent).toContain('Local')
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain('Remote')
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain('origin/feature/voice')

    const search = document.querySelector<HTMLInputElement>('input[placeholder="Search branches"]')
    await type(search, 'voice')
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain('master')
    await keydown(search, 'Enter')

    expect(combobox().textContent).toContain('origin/feature/voice')
    expect(document.querySelector('[role="dialog"]')?.textContent)
      .toContain('Fetches origin/feature/voice before creating.')
    expect(document.querySelector('[role="listbox"]')).toBeNull()

    const branchInput = document.querySelector<HTMLInputElement>('[role="dialog"] form input')
    await type(branchInput, 'feature/voice')
    await submit()

    expect(worktreeApi.createWorktree).toHaveBeenCalledWith('hst_1', 'repo_1', {
      branch: 'feature/voice',
      baseRef: 'refs/remotes/origin/feature/voice',
    })
  })

  it('retries after the branch list fails to load', async () => {
    branchApi.listBranches
      .mockRejectedValueOnce(new ApiError(503, 'host_offline', 'host is offline'))
      .mockResolvedValueOnce(branches)
    await render()

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Unable to load branches.')
    expect(createButton().disabled).toBe(true)

    const retry = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent === 'Retry')
    await click(retry ?? null)

    expect(branchApi.listBranches).toHaveBeenCalledTimes(2)
    expect(combobox().textContent).toContain('master')
    expect(createButton().disabled).toBe(false)
  })

  it('disables creation when the repository has no branches', async () => {
    branchApi.listBranches.mockResolvedValue([])
    await render()

    expect(document.querySelector('[role="dialog"]')?.textContent)
      .toContain('This repository has no branches yet.')
    expect(createButton().disabled).toBe(true)
  })
})
