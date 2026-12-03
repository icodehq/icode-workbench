export function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') {
    return undefined
  }
  for (const part of document.cookie.split(';')) {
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
