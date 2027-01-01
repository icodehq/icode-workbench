import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatBackgroundTask } from '@shared/client/types/chat'
import { useChatTaskStop, type ChatTaskStopController } from './use-chat-task-stop'

function createTickStore() {
  const listeners = new Set<() => void>()
  let snapshot = { tick: 0 }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => snapshot,
    emit: () => {
      snapshot = { tick: snapshot.tick + 1 }
      for (const listener of [...listeners]) listener()
    },
  }
}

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

  it('does not schedule a no-op state update when streamed tasks change identity', async () => {
    const store = createTickStore()
    let renders = 0
    function Live() {
      renders += 1
      const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      const tasks: ChatBackgroundTask[] = [{
        ...task,
        id: `task_${snapshot.tick}`,
        taskId: `task_${snapshot.tick}`,
        state: 'done',
      }]
      useChatTaskStop(tasks, true, async () => undefined)
      return createElement('div', null, snapshot.tick)
    }
    await act(async () => {
      root.render(createElement(Live))
    })
    const initial = renders
    for (let index = 0; index < 5; index += 1) {
      await act(async () => {
        store.emit()
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
    }
    // One render per emitted transcript snapshot; a no-op setStoppingKeys in
    // the effect would add a second render (and pending DefaultLane work) for
    // each streamed update.
    expect(renders - initial).toBe(5)
  })

  it('keeps stopping keys while their task stays active and clears them when it settles', async () => {
    const stopRequest = vi.fn(async () => undefined)
    let controller: ChatTaskStopController | null = null
    const onValue = (value: ChatTaskStopController) => { controller = value }
    await act(async () => {
      root.render(createElement(Harness, { tasks: [task], stopRequest, onValue }))
    })
    await act(async () => {
      await controller!.stopTask('task_1')
    })
    expect(controller!.stoppingKeys.has('task_1')).toBe(true)
    await act(async () => {
      root.render(createElement(Harness, { tasks: [{ ...task }], stopRequest, onValue }))
    })
    expect(controller!.stoppingKeys.has('task_1')).toBe(true)
    await act(async () => {
      root.render(createElement(Harness, {
        tasks: [{ ...task, state: 'done' }],
        stopRequest,
        onValue,
      }))
    })
    expect(controller!.stoppingKeys.size).toBe(0)
  })
})
