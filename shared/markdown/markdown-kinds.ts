/** Worktree paths use forward slashes; this mirrors the file-pane helpers. */

const MARKDOWN_EXTENSIONS = new Set([
  'md',
  'markdown',
  'mdown',
  'mkd',
  'mkdn',
  'mdwn',
])

/** True for the extensions GitHub renders as Markdown (case-insensitive). */
export function isMarkdownPath(path: string): boolean {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return false
  return MARKDOWN_EXTENSIONS.has(base.slice(dot + 1).toLowerCase())
}
