import { describe, expect, it } from 'vitest'
import { base64UrlEncode } from './base64'
import { parsePairingPayload, PairingPayloadError } from './pairing'
import { utf8ToBytes } from '@noble/hashes/utils'

const now = 1_800_000_000_000
const fp = `sha256:${'a'.repeat(64)}`
const payload = {
  v: 1,
  id: 'ins_desktop',
  n: 'LAPTOP-1',
  s: ['https://192.168.1.24:6768/', 'https://10.0.0.5:6768'],
  t: 'pair_ticket',
  exp: now + 60_000,
  fp,
  api: 2,
}

describe('parsePairingPayload', () => {
  it('parses and normalizes a QR payload', () => {
    const parsed = parsePairingPayload(JSON.stringify(payload), now)
    expect(parsed.instanceId).toBe('ins_desktop')
    expect(parsed.name).toBe('LAPTOP-1')
    expect(parsed.endpoints).toEqual(['https://192.168.1.24:6768', 'https://10.0.0.5:6768'])
    expect(parsed.fingerprint).toBe(fp)
    expect(parsed.ticket).toBe('pair_ticket')
    expect(parsed.apiVersion).toBe(2)
  })

  it('accepts an icode://pair link wrapping the payload', () => {
    const encoded = base64UrlEncode(utf8ToBytes(JSON.stringify(payload)))
    const parsed = parsePairingPayload(`icode://pair?p=${encoded}`, now)
    expect(parsed.instanceId).toBe('ins_desktop')
  })

  it('rejects expired, insecure, malformed and unsupported payloads', () => {
    expect(() => parsePairingPayload(JSON.stringify({ ...payload, exp: now - 1 }), now))
      .toThrowError(PairingPayloadError)
    expect(() => parsePairingPayload(JSON.stringify({ ...payload, s: ['http://192.168.1.24:6768'] }), now))
      .toThrowError(/HTTPS/u)
    expect(() => parsePairingPayload(JSON.stringify({ ...payload, fp: 'md5:abc' }), now))
      .toThrowError(/fingerprint/u)
    expect(() => parsePairingPayload(JSON.stringify({ ...payload, v: 2 }), now))
      .toThrowError(/Update/u)
    expect(() => parsePairingPayload('not a payload', now)).toThrowError(PairingPayloadError)
  })
})
