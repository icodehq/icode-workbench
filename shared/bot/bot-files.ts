/**
 * Pure helpers for files shown in a Bot's workspace: path normalization,
 * chat path candidates, and joining a workspace-relative path to its host
 * root. Hosts stay the confinement authority; these only keep the UI honest.
 */

const MAX_PATH_LENGTH = 2048
const MENTION_MAX_LENGTH = 512
const MENTION_EXTENSION = /^[A-Za-z0-9_][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,16}$/

/**
 * Resolve a slash path against a workspace directory and normalize `.`/`..`.
 * Returns null for absolute paths, Windows separators, NUL, or escapes above
 * the workspace root.
 */
export function normalizeBotWorkspacePath(raw: string, baseDir = ''): string | null {
  const value = raw.trim()
  if (value === '' || value.length > MAX_PATH_LENGTH) return null
  if (value.includes('\0') || value.includes('\\')) return null
  if (value.startsWith('/')) return null
  if (/^[A-Za-z]:/.test(value)) return null
  const combined = baseDir === '' ? value : `${baseDir}/${value}`
  const out: string[] = []
  for (const segment of combined.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(segment)
  }
  return out.length === 0 ? null : out.join('/')
}

/**
 * Whether an inline code span in a Bot chat looks like a workspace-relative
 * file path worth linking. Conservative on purpose: paths need a slash and a
 * file extension, so branches, commands, URLs and prose stay untouched.
 */
export function isBotFileMention(value: string): boolean {
  if (value === '' || value.length > MENTION_MAX_LENGTH) return false
  if (value.trim() !== value) return false
  if (/\s/.test(value)) return false
  if (value.includes(':') || value.includes('\\')) return false
  if (value.startsWith('/') || value.startsWith('.') || value.startsWith('~')) return false
  if (!value.includes('/')) return false
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return false
  }
  const last = segments[segments.length - 1] ?? ''
  if (!MENTION_EXTENSION.test(last)) return false
  return normalizeBotWorkspacePath(value) !== null
}
