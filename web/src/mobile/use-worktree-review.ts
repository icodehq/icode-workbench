import { useCallback, useEffect, useRef, useState } from 'react'
import { gitLog, gitStatus } from '@shared/client/api/git'
import { getWorktree } from '@shared/client/api/worktrees'
import type { GitLog, GitStatus } from '@shared/client/types/git'
import type { Worktree } from '@shared/client/types/worktree'

export interface WorktreeReviewState {
  worktree: Worktree | null
  status: GitStatus | null
  log: GitLog | null
  loading: boolean
  refreshing: boolean
  statusError: string | null
  logError: string | null
  refresh: () => void
}

/**
 * Read-only worktree data for the mobile sheet. The desktop panels own their
 * own live refresh loops; this hook fetches on open and on an explicit pull,
 * which keeps the phone network quiet while a sheet is closed.
 */
export function useWorktreeReview(
  hostId: string,
  worktreeId: string,
  open: boolean,
): WorktreeReviewState {
  const [worktree, setWorktree] = useState<Worktree | null>(null)
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [log, setLog] = useState<GitLog | null>(null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [logError, setLogError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const requestRef = useRef(0)

  const refresh = useCallback(() => {
    setNonce((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!open) return
    const token = ++requestRef.current
    const hasData = status !== null || log !== null
    if (hasData) setRefreshing(true)
    else setLoading(true)
    setStatusError(null)
    setLogError(null)
    const controller = new AbortController()

    void Promise.allSettled([
      getWorktree(hostId, worktreeId),
      gitStatus(hostId, worktreeId, true, controller.signal),
      gitLog(hostId, worktreeId, { limit: 40 }, controller.signal),
    ]).then(([worktreeResult, statusResult, logResult]) => {
      if (token !== requestRef.current) return
      if (worktreeResult.status === 'fulfilled') {
        setWorktree(worktreeResult.value.worktree)
      }
      if (statusResult.status === 'fulfilled') {
        setStatus(statusResult.value)
      } else {
        setStatusError(
          statusResult.reason instanceof Error
            ? statusResult.reason.message
            : 'Unable to read Git status.',
        )
      }
      if (logResult.status === 'fulfilled') {
        setLog(logResult.value)
      } else {
        setLogError(
          logResult.reason instanceof Error
            ? logResult.reason.message
            : 'Unable to read history.',
        )
      }
      setLoading(false)
      setRefreshing(false)
    })

    return () => controller.abort()
    // Refetch when the sheet opens or the user refreshes; keeping the previous
    // snapshot visible while refreshing avoids a blank sheet on reopen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, worktreeId, open, nonce])

  return {
    worktree,
    status,
    log,
    loading,
    refreshing,
    statusError,
    logError,
    refresh,
  }
}
