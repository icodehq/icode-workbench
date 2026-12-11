import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError } from '../client/api/client'
import { getSession } from '../client/api/sessions'
import type { Session } from '../client/types/session'

export type SessionSnapshotPhase = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error'

export interface SessionSnapshotError {
  code?: string
  message: string
}

export interface SessionSnapshotState {
  phase: SessionSnapshotPhase
  session: Session | null
  error: SessionSnapshotError | null
  reload: () => void
}

/**
 * Fetch one session snapshot while a preview needs lifecycle metadata. The
 * previous snapshot stays visible during refresh so ended-state actions do not
 * flicker.
 */
export function useSessionSnapshot(
  hostId: string,
  sessionId: string,
  options: { enabled: boolean; refreshKey?: number },
): SessionSnapshotState {
  const enabled = options.enabled
  const refreshKey = options.refreshKey ?? 0
  const [phase, setPhase] = useState<SessionSnapshotPhase>('idle')
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState<SessionSnapshotError | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const sessionRef = useRef<Session | null>(null)
  sessionRef.current = session
  const identityRef = useRef(`${hostId}\0${sessionId}`)

  const reload = useCallback(() => {
    setReloadNonce((current) => current + 1)
  }, [])

  useEffect(() => {
    if (!enabled) {
      setPhase('idle')
      setError(null)
      return
    }
    let cancelled = false
    const identity = `${hostId}\0${sessionId}`
    if (identityRef.current !== identity) {
      identityRef.current = identity
      sessionRef.current = null
      setSession(null)
    }
    setError(null)
    setPhase(sessionRef.current === null ? 'loading' : 'refreshing')
    getSession(hostId, sessionId)
      .then((result) => {
        if (cancelled) return
        setSession(result.session)
        setPhase('ready')
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setError(cause instanceof ApiError
          ? { code: cause.code, message: cause.message }
          : {
              message: cause instanceof Error
                ? cause.message
                : 'Unable to load the session.',
            })
        setPhase('error')
      })
    return () => {
      cancelled = true
    }
  }, [enabled, hostId, refreshKey, reloadNonce, sessionId])

  return { phase, session, error, reload }
}
