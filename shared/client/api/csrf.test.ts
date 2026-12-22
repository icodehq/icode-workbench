import { afterEach, describe, expect, it, vi } from 'vitest'
import { csrfToken, readCookie } from './csrf'

describe('cookies', () => {
  afterEach(() => {
    document.cookie = 'icode_csrf=; Max-Age=0; path=/'
  })

  it('reads the csrf cookie', () => {
    document.cookie = 'icode_csrf=csrf-token; path=/'
    expect(csrfToken()).toBe('csrf-token')
  })

  it('returns undefined for a missing cookie', () => {
    expect(readCookie('absent')).toBeUndefined()
  })

  it('returns undefined when document.cookie throws on an opaque origin', () => {
    const spy = vi.spyOn(document, 'cookie', 'get').mockImplementation(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError')
    })
    try {
      expect(csrfToken()).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })
})
