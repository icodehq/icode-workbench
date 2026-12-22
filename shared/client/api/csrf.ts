export function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') {
    return undefined
  }
  let cookies: string
  try {
    // Sandboxed WebViews (the host-delivered mobile shell) document.cookie
    // throws a SecurityError on opaque origins; these requests are authorized
    // by the native bridge rather than cookies, so a missing cookie is fine.
    cookies = document.cookie
  } catch {
    return undefined
  }
  for (const part of cookies.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) {
      return decodeURIComponent(rest.join('='))
    }
  }
  return undefined
}

export function csrfToken(): string | undefined {
  return readCookie('icode_csrf')
}
