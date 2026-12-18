import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setSocketOrigin } from '@shared/client/api/base'
import { installShellBridge } from './bridge'
import { ShellApp } from './ShellApp'
import './shell.css'

// The shell document is injected into a WebView or iframe; give the shared
// terminal controller a stable synthetic origin for ticket-only sockets. The
// WebSocket shim ignores the host part and forwards the path to the bridge.
setSocketOrigin('https://icode-shell.local')
const config = installShellBridge()

const container = document.getElementById('root')
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <ShellApp config={config} />
    </StrictMode>,
  )
}
