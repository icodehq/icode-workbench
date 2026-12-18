import { useCallback, useEffect, useRef, useState } from 'react'
import type { WslSnapshot } from './shell'

export interface WslController {
  apiAvailable: boolean
  snapshot: WslSnapshot | null
  loading: boolean
  loadError: string | null
  refresh: () => Promise<void>
  add: (distro: string) => Promise<void>
  remove: (distro: string) => Promise<void>
  retry: (distro: string) => Promise<void>
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Main-process WSL host state. The manager owns the bridge processes and
 * pushes transitions; a slow poll keeps host online state fresh while the
 * Settings card is open.
 */
export function useWsl(): WslController {
  const api = typeof window === 'undefined' ? undefined : window.icodeShell?.wsl
  const [snapshot, setSnapshot] = useState<WslSnapshot | null>(null)
  const [loading, setLoading] = useState(api !== undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const supportedRef = useRef(true)

  useEffect(() => {
    if (api === undefined) return
    let alive = true
    const load = (): Promise<void> => api.snapshot()
      .then((next) => {
        if (!alive) return
        if (next !== null) {
          supportedRef.current = next.supported
          setSnapshot(next)
          setLoadError(null)
        }
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(messageOf(cause))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    void load()
    const unsubscribe = api.onChanged((next) => {
      if (alive && next !== null) {
        supportedRef.current = next.supported
        setSnapshot(next)
        setLoadError(null)
      }
    })
    const timer = window.setInterval(() => {
      if (supportedRef.current && document.visibilityState === 'visible') void load()
    }, 2500)
    return () => {
      alive = false
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [api])

  const refresh = useCallback(async () => {
    if (api === undefined) return
    setLoading(true)
    try {
      const next = await api.refresh()
      if (next !== null) {
        supportedRef.current = next.supported
        setSnapshot(next)
        setLoadError(null)
      }
    } catch (cause) {
      setLoadError(messageOf(cause))
      throw cause
    } finally {
      setLoading(false)
    }
  }, [api])

  const add = useCallback(async (distro: string) => {
    if (api === undefined) throw new Error('WSL is unavailable.')
    const next = await api.add(distro)
    if (next !== null) {
      setSnapshot(next)
      setLoadError(null)
    }
  }, [api])

  const remove = useCallback(async (distro: string) => {
    if (api === undefined) throw new Error('WSL is unavailable.')
    const next = await api.remove(distro)
    if (next !== null) {
      setSnapshot(next)
      setLoadError(null)
    }
  }, [api])

  const retry = useCallback(async (distro: string) => {
    if (api === undefined) throw new Error('WSL is unavailable.')
    const next = await api.retry(distro)
    if (next !== null) {
      setSnapshot(next)
      setLoadError(null)
    }
  }, [api])

  return {
    apiAvailable: api !== undefined,
    snapshot,
    loading,
    loadError,
    refresh,
    add,
    remove,
    retry,
  }
}
