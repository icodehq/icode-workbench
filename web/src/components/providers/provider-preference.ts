const STORE = 'icode.web.provider.default'

/**
 * New-session provider preference per harness. Empty means the machine's own
 * CLI configuration, so choosing it clears any remembered override.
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
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(STORE)
    const parsed = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>)
    if (providerId.length === 0) delete parsed[harness]
    else parsed[harness] = providerId
    window.localStorage.setItem(STORE, JSON.stringify(parsed))
  } catch {
    // A blocked store must not prevent sessions.
  }
}
