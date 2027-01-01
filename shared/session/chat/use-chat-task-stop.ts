import { useCallback, useEffect, useRef, useState } from 'react'

import { isTaskActive, stopTaskKey } from '@shared/chat/subagents'
import type { ChatBackgroundTask } from '@shared/client/types/chat'

/** How long a stop request stays "stopping" without a matching task update. */
const STOP_SETTLE_TIMEOUT_MS = 20_000

function errorMessage(cause: unknown): string {
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : 'The background task could not be stopped.'
}

export interface ChatTaskStopController {
  stoppingKeys: ReadonlySet<string>
  stoppingAll: boolean
  error: string | null
  dismissError: () => void
  stopTask: (taskId: string) => Promise<void>
  stopAll: () => Promise<void>
}

export function useChatTaskStop(
  tasks: readonly ChatBackgroundTask[],
  supportsTaskStop: boolean,
  stopRequest: (taskId?: string) => Promise<void>,
): ChatTaskStopController {
  const [stoppingKeys, setStoppingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [stoppingAll, setStoppingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const stopRequestRef = useRef(stopRequest)
  stopRequestRef.current = stopRequest
  const stoppingKeysRef = useRef<ReadonlySet<string>>(stoppingKeys)
  stoppingKeysRef.current = stoppingKeys
  const stoppingAllRef = useRef(stoppingAll)
  stoppingAllRef.current = stoppingAll

  useEffect(() => {
    // `tasks` is a fresh array on every transcript update (including streamed
    // tokens). Avoid scheduling a no-op state update on each one: inside a
    // commit-triggered passive flush that leaves a DefaultLane update pending
    // and lets subsequent streamed store commits pile up nested updates.
    const current = stoppingKeysRef.current
    if (current.size === 0 && !stoppingAllRef.current) return
    const activeKeys = new Set(tasks.filter(isTaskActive).map(stopTaskKey))
    if (current.size > 0) {
      const next = new Set<string>()
      for (const key of current) {
        if (activeKeys.has(key)) next.add(key)
      }
      if (next.size !== current.size) {
        stoppingKeysRef.current = next
        setStoppingKeys(next)
      }
    }
    if (stoppingAllRef.current && activeKeys.size === 0) {
      stoppingAllRef.current = false
      setStoppingAll(false)
    }
  }, [tasks, stoppingAll])

  useEffect(() => {
    if (stoppingKeys.size === 0 && !stoppingAll) return
    const timer = window.setTimeout(() => {
      setStoppingKeys(new Set())
      setStoppingAll(false)
    }, STOP_SETTLE_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [stoppingKeys, stoppingAll])

  const stopTask = useCallback(async (taskId: string) => {
    if (!supportsTaskStop || taskId === '') return
    setError(null)
    setStoppingKeys((previous) => new Set(previous).add(taskId))
    try {
      await stopRequestRef.current(taskId)
    } catch (cause) {
      setStoppingKeys((previous) => {
        if (!previous.has(taskId)) return previous
        const next = new Set(previous)
        next.delete(taskId)
        return next
      })
      setError(errorMessage(cause))
    }
  }, [supportsTaskStop])

  const stopAll = useCallback(async () => {
    if (!supportsTaskStop) return
    const activeKeys = tasksRef.current.filter(isTaskActive).map(stopTaskKey)
    if (activeKeys.length === 0) return
    setError(null)
    setStoppingAll(true)
    setStoppingKeys((previous) => new Set([...previous, ...activeKeys]))
    try {
      await stopRequestRef.current(undefined)
    } catch (cause) {
      setStoppingAll(false)
      setStoppingKeys((previous) => {
        const next = new Set(previous)
        for (const key of activeKeys) next.delete(key)
        return next
      })
      setError(errorMessage(cause))
    }
  }, [supportsTaskStop])

  const dismissError = useCallback(() => setError(null), [])

  return { stoppingKeys, stoppingAll, error, dismissError, stopTask, stopAll }
}
