const NETWORK_SCHEMES = new Set(['http', 'https', 'ssh', 'git', 'git+ssh'])
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function isLocalOrFileInput(value: string): boolean {
  if (value.startsWith('/') || value.startsWith('\\\\')) return true
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  return value.toLowerCase().startsWith('file://')
}

function isScpLike(value: string): boolean {
  return /^[^/@\s:]+@[^/@\s:]+:.+/.test(value)
}

/** Mirrors the Electron clone URL allowlist for the clone dialog. */
export function isCloneableRemoteInput(value: string): boolean {
  if (value.length === 0 || value.length > 4096 || value !== value.trim()) return false
  if (value.startsWith('-') || hasControlCharacters(value)) return false
  if (value.includes('***') || value.includes('%2A%2A%2A')) return false
  const lower = value.toLowerCase()
  if (lower.startsWith('ext::') || lower.startsWith('fd::')) return false
  if (isLocalOrFileInput(value) || isScpLike(value)) return true
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(value)
  if (schemeMatch === null || schemeMatch[1] === undefined) return false
  if (!NETWORK_SCHEMES.has(schemeMatch[1].toLowerCase())) return false
  try {
    const parsed = new URL(value)
    return parsed.host.length > 0
  } catch {
    return false
  }
}

export function isSshCloneInput(value: string): boolean {
  const lower = value.toLowerCase()
  return lower.startsWith('ssh://') || lower.startsWith('git+ssh://') || isScpLike(value)
}

/** Suggestions follow the remote's last path segment without one `.git`. */
export function suggestedCloneName(value: string): string {
  let path = value.trim()
  if (path.length === 0) return ''
  if (isScpLike(path)) {
    path = path.slice(path.indexOf(':') + 1)
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)) {
    try {
      path = new URL(path).pathname
    } catch {
      return ''
    }
  }
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
  let name = parts[parts.length - 1] ?? ''
  if (name.toLowerCase().endsWith('.git')) name = name.slice(0, -4)
  return name
}

export function isValidCloneName(name: string): boolean {
  if (name.length === 0 || name.length > 200 || name !== name.trim()) return false
  if (name === '.' || name === '..') return false
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) return false
  if (name.endsWith('.') || name.endsWith(' ')) return false
  return !WINDOWS_RESERVED.test(name)
}

/** Joins parent and name without importing a platform path module. */
export function joinCloneDestination(parent: string, name: string): string {
  const separator = parent.includes('\\') && !parent.includes('/') ? '\\' : '/'
  const trimmed = parent.replace(/[\\/]+$/, '')
  return `${trimmed}${separator}${name}`
}
