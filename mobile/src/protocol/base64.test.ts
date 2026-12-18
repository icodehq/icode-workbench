import { describe, expect, it } from 'vitest'
import { base64Decode, base64Encode, base64UrlDecode, base64UrlEncode } from './base64'

describe('base64', () => {
  it('encodes and decodes bytes like Buffer', () => {
    const samples = [
      Uint8Array.from([]),
      Uint8Array.from([0]),
      Uint8Array.from([0, 1, 2]),
      Uint8Array.from([255, 128, 1, 2, 3, 4]),
      Uint8Array.from(Array.from({ length: 64 }, (_, index) => (index * 37) % 256)),
    ]
    for (const sample of samples) {
      const expected = Buffer.from(sample).toString('base64')
      expect(base64Encode(sample)).toBe(expected)
      expect(Array.from(base64Decode(expected))).toEqual(Array.from(sample))
    }
  })

  it('round-trips base64url', () => {
    const bytes = Uint8Array.from([251, 255, 190, 0, 1])
    const encoded = base64UrlEncode(bytes)
    expect(encoded).not.toMatch(/[+/=]/u)
    expect(Array.from(base64UrlDecode(encoded))).toEqual(Array.from(bytes))
  })

  it('rejects invalid characters', () => {
    expect(() => base64Decode('!!!!')).toThrow()
  })
})
