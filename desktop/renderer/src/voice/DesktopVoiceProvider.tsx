import { useEffect, useState, type ReactNode } from 'react'
import { VoiceController } from '@shared/voice/controller'
import { VoiceProvider } from '@shared/voice/context'
import { voiceAssetUrls } from '@shared/voice/urls'
import { WorkerVoiceEngine } from '@shared/voice/worker-engine'
import { createVoiceWorker } from './worker-factory'

/**
 * Wires the shared local-voice controller to Electron's restricted preload
 * bridge. Without the bridge (browser preview/web) the controller stays null
 * and every voice entry point is hidden.
 *
 * The controller lives in an effect so React StrictMode's development
 * setup/cleanup cycle creates a fresh, connected instance after disposing the
 * first one instead of leaving a disposed controller in the tree.
 */
export function DesktopVoiceProvider({ children }: { children: ReactNode }) {
  const [controller, setController] = useState<VoiceController | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const bridge = window.icodeShell?.voice
    if (bridge === undefined) {
      setController(null)
      return
    }
    const urls = voiceAssetUrls(window.location.href)
    const next = new VoiceController({
      bridge,
      createEngine: () => new WorkerVoiceEngine({ createWorker: createVoiceWorker }),
      modelBase: () => urls.modelBase,
      ortUrls: () => urls.ort,
    })
    setController(next)
    return () => {
      setController((current) => (current === next ? null : current))
      next.dispose()
    }
  }, [])

  return <VoiceProvider controller={controller}>{children}</VoiceProvider>
}
