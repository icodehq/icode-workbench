import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './AppRoot'
import { AuthProvider } from './state/AuthProvider'
import './styles/global.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('missing #root')
}

createRoot(root).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
)
