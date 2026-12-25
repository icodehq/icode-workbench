import { useEffect, useRef, useState } from 'react'
import { Alert } from '@shared/ui'
import { fileBuffers, useFileBufferVersion } from '@shared/workbench/files/file-buffers'
import {
  buildHotExitSnapshot,
  hotExitClientId,
  loadHotExit,
  saveHotExit,
} from '@shared/workbench/files/hot-exit'
import type { RestorableFileTabs, WorkspaceTabsState } from '@shared/workbench/workspace-tabs'
import { useT } from '@shared/i18n'

interface HotExitKeeperProps {
  state: WorkspaceTabsState
  onRestore: (snapshot: RestorableFileTabs) => void
}

/**
 * Persists file tabs and buffers while the workbench is open, restores them on
 * reload, and asks the browser to warn when dirty buffers would be lost. Mount
 * it once at the shell root so view switches never remount and replay restore.
 */
export function HotExitKeeper({ state, onRestore }: HotExitKeeperProps) {
  const t = useT()
  const version = useFileBufferVersion()
  const clientId = useRef(hotExitClientId())
  const restored = useRef(false)
  const [persistError, setPersistError] = useState<string | null>(null)

  useEffect(() => {
    if (restored.current) return
    const id = clientId.current
    if (id === '') return
    let cancelled = false
    void loadHotExit(id).then((snapshot) => {
      // StrictMode runs this effect twice; ignore the cancelled first pass and
      // only apply the saved snapshot once per page load.
      if (cancelled || restored.current) return
      restored.current = true
      if (snapshot === null) return
      fileBuffers.restore(snapshot.buffers)
      onRestore(snapshot)
    })
    return () => {
      cancelled = true
    }
  }, [onRestore])

  useEffect(() => {
    const id = clientId.current
    if (id === '') return
    const timer = window.setTimeout(() => {
      void saveHotExit(id, buildHotExitSnapshot(state, fileBuffers.snapshot()))
        .then((saved) => {
          setPersistError(saved ? null : t('Could not save unsaved buffers for this tab.'))
        })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [state, version])

  useEffect(() => {
    const id = clientId.current
    if (id === '') return
    const flush = (): void => {
      void saveHotExit(id, buildHotExitSnapshot(state, fileBuffers.snapshot()))
    }
    const unload = (event: BeforeUnloadEvent): void => {
      flush()
      if (fileBuffers.hasDirty()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', unload)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', unload)
    }
  }, [state])

  return persistError === null ? null : (
    <div className="shrink-0 px-3 py-1.5">
      <Alert type="warning" showIcon message={persistError} closable onClose={() => setPersistError(null)} />
    </div>
  )
}
