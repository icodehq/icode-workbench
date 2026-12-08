import { describe, expect, it } from 'vitest'
import { COARSE_PHONE_MEDIA, MOBILE_SHELL_MEDIA, decideShell, withShell } from './shell'

function probe(search: string, matches: (query: string) => boolean) {
  return { search, matches }
}

describe('decideShell', () => {
  it('defaults to desktop on a wide fine-pointer screen', () => {
    expect(decideShell(probe('', () => false))).toBe('desktop')
  })

  it('uses the mobile shell on a narrow screen', () => {
    expect(decideShell(probe('', (q) => q === MOBILE_SHELL_MEDIA))).toBe('mobile')
  })

  it('uses the mobile shell on a coarse-pointer phone in landscape', () => {
    expect(decideShell(probe('', (q) => q === COARSE_PHONE_MEDIA))).toBe('mobile')
  })

  it('keeps tablets on the desktop shell', () => {
    expect(decideShell(probe('', () => false))).toBe('desktop')
  })

  it('lets ?ui override the media queries in both directions', () => {
    expect(decideShell(probe('?ui=mobile', () => false))).toBe('mobile')
    expect(decideShell(probe('?ui=desktop', () => true))).toBe('desktop')
  })

  it('ignores unknown ui values', () => {
    expect(decideShell(probe('?ui=tablet', (q) => q === MOBILE_SHELL_MEDIA))).toBe('mobile')
  })
})

describe('withShell', () => {
  it('forces the chosen shell and keeps the context path, params and hash', () => {
    const url = withShell('http://example.test/icode/?x=1#phone', 'desktop')
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/icode/')
    expect(parsed.searchParams.get('ui')).toBe('desktop')
    expect(parsed.searchParams.get('x')).toBe('1')
    expect(parsed.hash).toBe('#phone')
  })
})
