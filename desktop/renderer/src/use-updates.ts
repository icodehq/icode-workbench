import { useCallback, useEffect, useState } from 'react'
import type { UpdateState } from './shell'

const UNSUPPORTED: UpdateState = {
  status: 'disabled',
  autoCheck: true,
  supported: false,
  currentVersion: '',
  checkedAt: null,
}

/** Main-process update state, streamed over the shell bridge. */
export function useUpdates(): {
  state: UpdateState | null
  check: () => void
  download: () => void
  install: () => void
  setAutoCheck: (enabled: boolean) => void
} {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    let cancelled = false
    const api = window.icodeShell?.updates
    if (api === undefined) {
      setState(UNSUPPORTED)
      return
    }
    api.state()
      .then((next) => {
        if (!cancelled && next !== null) setState(next)
      })
      .catch(() => undefined)
    const unsubscribe = api.onState((next) => setState(next))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const check = useCallback(() => {
    void window.icodeShell?.updates.check()
      .then((next) => { if (next !== null) setState(next) })
      .catch(() => undefined)
  }, [])
  const download = useCallback(() => {
    void window.icodeShell?.updates.download()
      .then((next) => { if (next !== null) setState(next) })
      .catch(() => undefined)
  }, [])
  const install = useCallback(() => {
    void window.icodeShell?.updates.install().catch(() => undefined)
  }, [])
  const setAutoCheck = useCallback((enabled: boolean) => {
    setState((current) => (current === null ? current : { ...current, autoCheck: enabled }))
    void window.icodeShell?.updates.setAutoCheck(enabled)
      .then((next) => { if (next !== null) setState(next) })
      .catch(() => undefined)
  }, [])

  return { state, check, download, install, setAutoCheck }
}
