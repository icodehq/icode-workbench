export type ThemePreference = 'system' | 'dark' | 'light'

const THEME_KEY = 'icode.desktop.theme'

export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_KEY)
    return stored === 'dark' || stored === 'light' ? stored : 'system'
  } catch {
    return 'system'
  }
}

export function applyThemePreference(preference: ThemePreference): void {
  const root = document.documentElement
  if (preference === 'system') delete root.dataset.theme
  else root.dataset.theme = preference
  root.style.colorScheme = preference === 'system' ? '' : preference
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_KEY, preference)
  } catch {
    // Per-window preference only.
  }
  applyThemePreference(preference)
  window.dispatchEvent(new Event('icode:theme-change'))
}
