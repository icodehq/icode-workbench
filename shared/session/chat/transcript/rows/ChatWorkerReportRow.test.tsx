import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatRow } from '@shared/chat/projection'

import {
  ChatWorkerReportActionsContext,
  ChatWorkerReportRow,
  type ChatWorkerReportActions,
} from './ChatWorkerReportRow'

const row = {
  kind: 'worker-report',
  id: 'worker:trn_1',
  workerId: 'wrk_1',
  title: 'Fix login',
  repo: 'hst/iCode',
  branch: 'icode/wt_1',
  status: 'completed',
  report: '',
} as Extract<ChatRow, { kind: 'worker-report' }>

describe('ChatWorkerReportRow', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    vi.clearAllMocks()
  })

  async function render(actions: ChatWorkerReportActions): Promise<void> {
    await act(async () => {
      root.render(createElement(ChatWorkerReportActionsContext.Provider, { value: actions },
        createElement(ChatWorkerReportRow, { row })))
    })
  }

  function labels(): string[] {
    return [...document.querySelectorAll('button')]
      .map((entry) => entry.textContent?.trim() ?? '')
  }

  it('offers Clean up beside the open and review actions', async () => {
    const cleanUp = vi.fn()
    await render({
      openWorker: vi.fn(),
      canOpen: () => true,
      canReview: () => true,
      cleanUp,
      canCleanUp: () => true,
    })

    expect(labels()).toEqual(['Review changes', 'Open worker', 'Clean up…'])
    await act(async () => {
      [...document.querySelectorAll('button')]
        .find((entry) => entry.textContent?.trim() === 'Clean up…')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(cleanUp).toHaveBeenCalledWith('wrk_1')
  })

  it('hides the actions after a worker is cleaned up', async () => {
    await render({
      openWorker: vi.fn(),
      canOpen: () => false,
      canReview: () => false,
      cleanUp: vi.fn(),
      canCleanUp: () => false,
    })
    expect(labels()).toEqual([])
    expect(document.querySelector('.chat-worker-actions')).toBeNull()
  })
})
