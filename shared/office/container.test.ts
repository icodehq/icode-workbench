import { describe, expect, it } from 'vitest'

import { sniffOfficeContainer } from './container'

const ZIP = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0)
const COMPOUND = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0)

describe('sniffOfficeContainer', () => {
  it('accepts an OOXML ZIP for the ZIP-backed families', () => {
    expect(sniffOfficeContainer(ZIP, 'docx')).toEqual({
      container: 'zip',
      passwordProtected: false,
      valid: true,
    })
    expect(sniffOfficeContainer(ZIP, 'xlsx').valid).toBe(true)
    expect(sniffOfficeContainer(ZIP, 'pptx').valid).toBe(true)
    expect(sniffOfficeContainer(ZIP, 'ods').valid).toBe(true)
  })

  it('accepts a compound file only for legacy .xls', () => {
    expect(sniffOfficeContainer(COMPOUND, 'xls')).toEqual({
      container: 'compound',
      passwordProtected: false,
      valid: true,
    })
    expect(sniffOfficeContainer(ZIP, 'xls').valid).toBe(false)
  })

  it('treats OOXML behind a compound file as password-protected', () => {
    expect(sniffOfficeContainer(COMPOUND, 'docx')).toEqual({
      container: 'compound',
      passwordProtected: true,
      valid: false,
    })
  })

  it('rejects unknown and truncated containers', () => {
    expect(sniffOfficeContainer(Uint8Array.of(1, 2, 3), 'docx')).toEqual({
      container: 'unknown',
      passwordProtected: false,
      valid: false,
    })
    expect(sniffOfficeContainer(new Uint8Array(0), 'xlsx').valid).toBe(false)
    expect(sniffOfficeContainer(ZIP.slice(0, 2), 'docx').valid).toBe(false)
  })
})
