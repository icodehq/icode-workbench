import { useEffect, useRef } from 'react'

/**
 * Reload the cached transcript when the pane is shown or the session comes
 * back from a non-live state.
 *
 * A chat store outlives both the tab and the session process. If it missed a
 * turn's terminal event on the way down, `activeTurn()` keeps returning that
 * turn: the composer stays in Stop mode, sends stay queued, and stops cancel a
 * turn the fresh incarnation has never seen. The host's durable turns are
 * authoritative, so resync them at the points where the session is known to be
 * usable again.
 */
export function useChatSessionReconcile(
  sessionState: string | null | undefined,
  visible: boolean,
  reload: () => void,
): void {
  const previousState = useRef<string | null | undefined>(undefined)
  const wasVisible = useRef(false)

  useEffect(() => {
    const previous = previousState.current
    previousState.current = sessionState
    if (
      sessionState === 'live'
      && previous !== undefined
      && previous !== null
      && previous !== 'live'
    ) {
      reload()
    }
  }, [sessionState, reload])

  useEffect(() => {
    if (!visible) {
      wasVisible.current = false
      return
    }
    if (wasVisible.current) return
    wasVisible.current = true
    reload()
  }, [visible, reload])
}
