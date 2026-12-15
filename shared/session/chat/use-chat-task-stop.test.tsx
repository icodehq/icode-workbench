import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatBackgroundTask } from '@shared/client/types/chat'
import { useChatTaskStop, type ChatTaskStopController } from './use-chat-task-stop'

const task: ChatBackgroundTask = {
  id: 'task_1',
  taskId: 'task_1',
  kind: 'command',
  label: 'dev server',
  state: 'working',
}

function Harness({
  tasks,
  stopRequest,
  onValue,
}: {
  tasks: ChatBackgroundTask[]
  stopRequest: (taskId?: string) => Promise<void>
  onValue: (controller: ChatTaskStopController) => void
}) {
  const controller = useChatTaskStop(tasks, true, stopRequest)
  onValue(controller)
  return createElement('div', null, controller.stoppingAll ? 'stopping all' : 'idle')
}

describe('useChatTaskStop', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  it('clears stopping state after the settle timeout when no task update arrives', async () => {
    vi.useFakeTimers()
    let controller: ChatTaskStopController | null = null
    const stopRequest = vi.fn(async () => undefined)
    await act(async () => {
      root.render(createElement(Harness, {
        tasks: [task],
        stopRequest,
        onValue: (value: ChatTaskStopController) => {
          controller = value
        },
      }))
    })
    await act(async () => {
      await controller!.stopAll()
    })
    expect(stopRequest).toHaveBeenCalledWith(undefined)
    expect(controller!.stoppingAll).toBe(true)
    expect(controller!.stoppingKeys.has('task_1')).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(20_000)
    })
    expect(controller!.stoppingAll).toBe(false)
    expect(controller!.stoppingKeys.size).toBe(0)
  })
})
