/**
 * The shell is chosen once at boot. A live media-query listener would swap the
 * whole workbench when a phone's keyboard or browser chrome changes the layout
 * viewport, which loses the user's place mid-task.
 *
 * `?ui=mobile` / `?ui=desktop` is the deliberate escape hatch for testing and
 * for a phone that needs the desktop layout.
 */
export type Shell = 'mobile' | 'desktop'

export const MOBILE_SHELL_MEDIA = '(max-width: 767.98px)'
export const COARSE_PHONE_MEDIA = '(pointer: coarse) and (max-width: 1023.98px)'

export interface ShellProbe {
  search: string
  matches: (query: string) => boolean
}

export function decideShell(probe: ShellProbe): Shell {
  const forced = new URLSearchParams(probe.search).get('ui')
  if (forced === 'mobile' || forced === 'desktop') return forced

  // Phone portrait, or a coarse-pointer phone in landscape whose width is
  // past the plain narrow breakpoint. Tablets stay on the desktop layout.
  if (probe.matches(MOBILE_SHELL_MEDIA)) return 'mobile'
  if (probe.matches(COARSE_PHONE_MEDIA)) return 'mobile'
  return 'desktop'
}

export function detectShell(): Shell {
  if (typeof window === 'undefined') return 'desktop'
  const query = typeof window.matchMedia === 'function'
    ? window.matchMedia.bind(window)
    : null
  return decideShell({
    search: window.location.search,
    matches: (media) => query !== null && query(media).matches,
  })
}

/** A link that keeps the current path and hash but forces the other shell. */
export function withShell(href: string, shell: Shell): string {
  const url = new URL(href)
  url.searchParams.set('ui', shell)
  return url.toString()
}
