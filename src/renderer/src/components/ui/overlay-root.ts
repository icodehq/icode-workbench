/**
 * The layer dialogs and their popups render into, outside the application
 * root. Keeping both here means a popup is never clipped by the pane that
 * opened it and never sits under the app root's stacking context. The shell
 * supplies `#overlay-root`; tests and reloads without it get one on demand.
 */
export function overlayRoot(): HTMLElement {
  const existing = document.getElementById('overlay-root')
  if (existing !== null) return existing
  const root = document.createElement('div')
  root.id = 'overlay-root'
  document.body.appendChild(root)
  return root
}
