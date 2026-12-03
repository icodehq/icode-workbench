import { afterEach, describe, expect, it } from 'vitest'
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
})
