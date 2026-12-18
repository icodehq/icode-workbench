export function harnessLabel(harness: string): string {
  const value = harness.trim().toLowerCase()
  switch (value) {
    case 'claude':
      return 'Claude Code'
    case 'codex':
      return 'Codex'
    case 'shell':
      return 'Shell'
    case 'opencode':
      return 'OpenCode'
    case 'gemini':
      return 'Gemini CLI'
    case 'cursor':
      return 'Cursor'
    default:
      return value === '' ? 'Agent' : `${value.charAt(0).toUpperCase()}${value.slice(1)}`
  }
}

/** Harness mark used in compact session rows (prototype: C / X). */
export function harnessLetter(harness: string): string {
  const value = harness.trim().toLowerCase()
  if (value === 'claude') return 'C'
  if (value === 'codex') return 'X'
  if (value === 'shell') return '$'
  return value === '' ? '?' : value.charAt(0).toUpperCase()
}

export function platformLabel(platform: string): string {
  const value = platform.trim().toLowerCase()
  if (value === 'darwin') return 'macOS'
  if (value === 'win32' || value === 'windows') return 'Windows'
  if (value === 'linux') return 'Linux'
  return value === '' ? '' : `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

/** Compact elapsed time for activity rows: 42s, 2m, 3h, 2d. */
export function formatElapsed(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

/** Append an alpha channel to a 6-digit theme hex color. */
export function withAlpha(hex: string, alpha: number): string {
  const value = Math.max(0, Math.min(1, alpha))
  const channel = Math.round(value * 255).toString(16).padStart(2, '0')
  return hex.length === 7 ? `${hex}${channel}` : hex
}
