import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeRemovalPreview } from '@shared/client/types/worktree'

const worktreeApi = vi.hoisted(() => ({
  previewWorktreeRemoval: vi.fn(),
  removeWorktree: vi.fn(),
}))

vi.mock('@shared/client/api/worktrees', () => worktreeApi)

import { RemoveWorktreeDialog } from './RemoveWorktreeDialog'

const worktree = { id: 'wt_1', path: '/repo/wt_1', branch: 'feature/x' }

function preview(overrides: Partial<WorktreeRemovalPreview> = {}): WorktreeRemovalPreview {
  return {
    pathExists: true,
    dirtyFiles: 0,
    dirtyExact: true,
    unmergedCommits: 0,
    branch: 'feature/x',
    branchExists: true,
    sessionCount: 0,
    ...overrides,
  }
}

describe('RemoveWorktreeDialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    worktreeApi.previewWorktreeRemoval.mockReset()
    worktreeApi.removeWorktree.mockReset()
    worktreeApi.removeWorktree.mockResolvedValue({
      result: { worktreeId: 'wt_1', branchDeleted: false },
    })
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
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

  async function render(overrides: {
    confirmRemoval?: (deleteBranch: boolean) => Promise<string | undefined>
    title?: string
    description?: string
    confirmLabel?: string
    onRemoved?: (error?: string) => void
    onClose?: () => void
  } = {}) {
    const onRemoved = overrides.onRemoved ?? vi.fn()
    const onClose = overrides.onClose ?? vi.fn()
    await act(async () => {
      root.render(createElement(RemoveWorktreeDialog, {
        open: true,
        hostId: 'hst_1',
        repoLabel: 'atlas',
        worktree,
        onClose,
        onRemoved,
        ...(overrides.confirmRemoval === undefined ? {} : { confirmRemoval: overrides.confirmRemoval }),
        ...(overrides.title === undefined ? {} : { title: overrides.title }),
        ...(overrides.description === undefined ? {} : { description: overrides.description }),
        ...(overrides.confirmLabel === undefined ? {} : { confirmLabel: overrides.confirmLabel }),
      }))
    })
    await flush()
    return { onRemoved, onClose }
  }

  function checkbox(): HTMLInputElement {
    const element = document.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  function button(label: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll('button')]
      .find((entry) => entry.textContent?.trim() === label)
  }

  it('explains a missing folder, shows unknown dirty files, and disables a missing branch', async () => {
    worktreeApi.previewWorktreeRemoval.mockResolvedValue(preview({
      pathExists: false,
      dirtyExact: false,
      unmergedCommits: 2,
      branchExists: false,
      sessionCount: 1,
    }))
    await render()

    expect(document.body.textContent).toContain(
      'The worktree folder is missing on disk. Removing clears iCode’s record and prunes stale Git metadata.',
    )
    expect(document.body.textContent).not.toContain('Removing the worktree deletes its checkout.')
    expect(document.body.textContent).toContain('Uncommitted files')
    expect(document.body.textContent).toContain('—')
    expect(document.body.textContent).not.toContain('Uncommitted files0')
    expect(document.body.textContent).toContain(
      'Removing the worktree also deletes its sessions. Running sessions are stopped first.',
    )
    expect(document.body.textContent).toContain('Sessions1')

    const box = checkbox()
    expect(box.checked).toBe(false)
    expect(box.disabled).toBe(true)
    expect(document.body.textContent).toContain('Branch no longer exists')
    expect(document.body.textContent).not.toContain('Delete the branch too')
  })

  it('keeps branch deletion available for a present checkout', async () => {
    worktreeApi.previewWorktreeRemoval.mockResolvedValue(preview({ dirtyFiles: 3 }))
    await render()

    expect(document.body.textContent).toContain('Removing the worktree deletes its checkout. It does not remove the repository.')
    expect(document.body.textContent).not.toContain(
      'The worktree folder is missing on disk. Removing clears iCode’s record and prunes stale Git metadata.',
    )
    expect(document.body.textContent).toContain('Uncommitted files3')
    const box = checkbox()
    expect(box.disabled).toBe(false)
    expect(document.body.textContent).toContain('Delete the branch too')
  })

  it('confirms with the effective branch choice and passes a branch error through', async () => {
    worktreeApi.previewWorktreeRemoval.mockResolvedValue(preview({ branchExists: false }))
    const confirmRemoval = vi.fn().mockResolvedValue('branch was not deleted')
    const { onRemoved, onClose } = await render({ confirmRemoval })

    await act(async () => {
      button('Remove worktree')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()

    expect(confirmRemoval).toHaveBeenCalledWith(false)
    expect(onRemoved).toHaveBeenCalledWith('branch was not deleted')
    expect(onClose).toHaveBeenCalled()
  })

  it('supports the Bot cleanup labels and confirmation callback', async () => {
    worktreeApi.previewWorktreeRemoval.mockResolvedValue(preview({ sessionCount: 1 }))
    const confirmRemoval = vi.fn().mockResolvedValue(undefined)
    const { onRemoved, onClose } = await render({
      confirmRemoval,
      title: 'Clean up worker',
      description: 'Fix login · atlas',
      confirmLabel: 'Clean up',
    })

    expect(document.body.textContent).toContain('Clean up worker')
    expect(document.body.textContent).toContain('Fix login · atlas')
    expect(checkbox().checked).toBe(false)

    await act(async () => {
      button('Clean up')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()

    expect(confirmRemoval).toHaveBeenCalledWith(false)
    expect(onRemoved).toHaveBeenCalledWith(undefined)
    expect(onClose).toHaveBeenCalled()
  })
})
