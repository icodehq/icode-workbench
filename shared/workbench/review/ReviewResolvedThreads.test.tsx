import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { ReviewThread } from '@shared/client/types/review'
import { ReviewResolvedThreads } from './ReviewResolvedThreads'

const identity = { hostId: 'hst_1', worktreeId: 'wt_1' }

const resolved: ReviewThread = {
  id: 'rvt_resolved',
  worktreeId: 'wt_1',
  filePath: 'src/a.ts',
  side: 'new',
  line: 4,
  excerpt: 'const a = 1',
  scope: 'unstaged',
  comments: [{
    id: 'rvc_1',
    body: 'Resolved note body',
    createdAt: 1,
    updatedAt: 1,
    sentAt: 2,
    sentToLabel: 'Claude Code',
  }],
  resolvedAt: 9,
  createdAt: 1,
  updatedAt: 9,
}

describe('ReviewResolvedThreads', () => {
  let container: HTMLDivElement
  let root: Root

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    container?.remove()
  })

  it('collapses resolved threads by default and expands on toggle', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(ReviewResolvedThreads, { identity, threads: [resolved] }))
    })
    const toggle = container.querySelector<HTMLButtonElement>('[data-review-resolved-toggle]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('Resolved note body')
    await act(async () => {
      toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.textContent).toContain('Resolved note body')
    expect(container.textContent).toContain('Reopen')
  })
})
