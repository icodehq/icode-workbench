import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { ReviewNotesIndexButton } from './ReviewNotesIndexButton'

function thread(overrides: Partial<ReviewThread> & { id: string }): ReviewThread {
  return {
    worktreeId: 'wt_1',
    filePath: 'src/a.ts',
    side: 'new',
    line: 4,
    excerpt: 'const a = 1',
    scope: 'unstaged',
    comments: [{ id: `${overrides.id}_c`, body: `Note ${overrides.id}`, createdAt: 1, updatedAt: 1 }],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('ReviewNotesIndexButton', () => {
  let container: HTMLDivElement
  let root: Root

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    container?.remove()
  })

  it('lists threads grouped by file and opens one on click', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const pending = thread({ id: 't1' })
    const sent = thread({
      id: 't2',
      line: 9,
      comments: [{
        id: 't2_c',
        body: 'Sent note',
        createdAt: 1,
        updatedAt: 1,
        sentAt: 2,
        sentToLabel: 'Claude Code',
      }],
    })
    const onOpenThread = vi.fn()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(ReviewNotesIndexButton, {
        threads: [sent, pending],
        onOpenThread,
      }))
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Review notes index"]')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Review notes')
    expect(document.body.textContent).toContain('Note t1')
    expect(document.body.textContent).toContain('Sent note')

    const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .filter((button) => button.textContent?.includes('Note t1') || button.textContent?.includes('Sent note'))
    expect(rows.length).toBeGreaterThan(0)
    const target = rows.find((button) => button.textContent?.includes('Note t1'))
    await act(async () => {
      target?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onOpenThread).toHaveBeenCalledWith(pending)
  })
})
