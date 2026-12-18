/**
 * HTML preview kinds shared by the desktop renderer and previews.
 *
 * Mirrors the entry extension allowlist in server/internal/api/htmlpreview.go.
 */

function extensionOf(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** True for the HTML documents the preview pane opens. */
export function isHtmlPath(path: string): boolean {
  const extension = extensionOf(path)
  return extension === 'html' || extension === 'htm'
}
