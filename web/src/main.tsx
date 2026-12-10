import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './AppRoot'
import { AuthProvider } from './state/AuthProvider'
import { detectShell } from './shell'
import 'katex/dist/katex.min.css'
import './styles/global.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('missing #root')
}

// Decide once, before the first paint. CSS can key off data-shell without
// waiting for React, and the choice survives keyboard/rotation resizes.
const shell = detectShell()
document.documentElement.dataset.shell = shell

createRoot(root).render(
  <StrictMode>
    <AuthProvider>
      <App shell={shell} />
    </AuthProvider>
  </StrictMode>,
)
