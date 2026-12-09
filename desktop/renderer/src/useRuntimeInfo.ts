import { useEffect, useState } from 'react'

export interface RuntimeInfo {
  embedded: boolean
  apiOrigin: string | null
  wsOrigin: string | null
}

const BROWSER_RUNTIME: RuntimeInfo = { embedded: false, apiOrigin: null, wsOrigin: null }

/**
 * The shell reports the local API origin so the renderer can open ticket-only
 * WebSockets directly. Browser/dev builds fall back to the page origin.
 */
export function useRuntimeInfo(): RuntimeInfo | null {
  const bridge = typeof window === 'undefined' ? undefined : window.icodeShell?.runtime
  const [info, setInfo] = useState<RuntimeInfo | null>(bridge ? null : BROWSER_RUNTIME)

  useEffect(() => {
    if (!bridge) {
      setInfo(BROWSER_RUNTIME)
      return
    }
    let alive = true
    bridge
      .info()
      .then((value) => {
        if (alive) setInfo(value ?? BROWSER_RUNTIME)
      })
      .catch(() => {
        if (alive) setInfo(BROWSER_RUNTIME)
      })
    return () => {
      alive = false
    }
  }, [bridge])

  return info
}
