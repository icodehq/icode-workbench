import { describe, expect, it } from 'vitest'
import { base64Encode } from './base64'
import {
  deviceIdentityFromPrivateKey,
  pairProofMessage,
  signPairProof,
  verifyPairProof,
} from './device-key'

describe('device-key', () => {
  it('derives a deterministic Ed25519 identity and verifies pair proofs', () => {
    const privateKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1)
    const identity = deviceIdentityFromPrivateKey(privateKey)
    expect(identity.publicKey).toHaveLength(32)
    expect(deviceIdentityFromPrivateKey(privateKey).publicKey).toEqual(identity.publicKey)
    expect(base64Encode(identity.publicKey)).toMatch(/^[A-Za-z0-9+/]+=*$/u)

    const ticket = 'pair_test_ticket'
    const proof = signPairProof(privateKey, ticket)
    expect(proof).toHaveLength(64)
    expect(verifyPairProof(identity.publicKey, ticket, proof)).toBe(true)
    expect(verifyPairProof(identity.publicKey, 'other', proof)).toBe(false)
    expect(new TextDecoder().decode(pairProofMessage(ticket))).toBe(`icode-pair-v1:${ticket}`)
  })
})
