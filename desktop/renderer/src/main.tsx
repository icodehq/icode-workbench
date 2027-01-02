import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setSocketOrigin } from '@shared/client/api/base'
import { applyMotionPreference } from '@shared/motion/motion-preference'
import { App } from './App'
import { DesktopWorkbench } from './DesktopWorkbench'
import { applyThemePreference, readThemePreference } from './theme'
import { DesktopVoiceProvider } from './voice/DesktopVoiceProvider'
import 'katex/dist/katex.min.css'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('missing #root')

const preview = new URLSearchParams(window.location.search).get('preview') === '1'
document.documentElement.dataset.shellPlatform = window.icodeShell?.platform ?? 'browser'
applyMotionPreference()

async function bootstrap(): Promise<void> {
  applyThemePreference(readThemePreference())
  try {
    const info = await window.icodeShell?.runtime.info()
    if (info?.apiOrigin) setSocketOrigin(info.apiOrigin)
  } catch {
    // The browser preview keeps the page origin.
  }
  createRoot(container!).render(
    <StrictMode>
      <DesktopVoiceProvider>
        <div className="app-frame h-full overflow-hidden bg-canvas">
          {preview ? <App /> : <DesktopWorkbench />}
        </div>
      </DesktopVoiceProvider>
    </StrictMode>,
  )
}

void bootstrap()
