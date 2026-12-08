const STORE = 'icode.web.provider.default'

/**
 * New-session provider preference per harness. This is a browser convenience,
 * mirroring the desktop's per-harness selection; the server still validates the
 * provider on every session.
 */
export function readProviderPreference(harness: string): string {
  if (typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(STORE)
    if (raw === null) return ''
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const value = parsed[harness]
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

export function rememberProviderPreference(harness: string, providerId: string): void {
  if (typeof window === 'undefined' || providerId.length === 0) return
  try {
    const raw = window.localStorage.getItem(STORE)
    const parsed = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>)
    parsed[harness] = providerId
    window.localStorage.setItem(STORE, JSON.stringify(parsed))
  } catch {
    // A blocked store must not prevent sessions.
  }
}
