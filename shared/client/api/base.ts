/**
 * The path prefix where the Web client is mounted. It is derived from the
 * document URL so one bundle works at "/" or behind a context path such as
 * "/icode". Vite emits relative asset URLs for the same reason.
 */
export function appBasePath(): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return ''
  try {
    const url = new URL(document.baseURI || window.location.href)
    const path = url.pathname.replace(/\/+$/, '')
    return path === '' || path === '/' ? '' : path
  } catch {
    return ''
  }
}

/** Prefix an API or WebSocket path with the app's context path. */
export function apiPath(path: string): string {
  if (!path.startsWith('/v1')) return path
  const base = appBasePath()
  return base === '' ? path : `${base}${path}`
}

/**
 * Origin used to construct ticket-only WebSocket URLs.
 *
 * Browser clients default to the page origin. The desktop shell sets the
 * embedded API's TLS origin once before rendering so shared controllers do
 * not try to open sockets against `icode://app`.
 */
let socketOriginOverride = ''

export function setSocketOrigin(origin: string): void {
  socketOriginOverride = origin.replace(/\/+$/, '')
}

export function socketOrigin(): string {
  if (socketOriginOverride !== '') return socketOriginOverride
  if (typeof window !== 'undefined') return window.location.href
  return 'http://localhost/'
}
