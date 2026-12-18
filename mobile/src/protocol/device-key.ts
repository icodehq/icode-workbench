import * as ed from '@noble/ed25519'
import { sha512 } from '@noble/hashes/sha512'
import { utf8ToBytes } from '@noble/hashes/utils'

// noble/ed25519 uses an injectable SHA-512 implementation; wire the sync one
// so key derivation and signing work on Hermes without async crypto hooks.
ed.etc.sha512Sync = (...messages: Uint8Array[]) => sha512(ed.etc.concatBytes(...messages))

export const PAIR_PROOF_PREFIX = 'icode-pair-v1:'
export const PRIVATE_KEY_BYTES = 32
export const PUBLIC_KEY_BYTES = 32

export interface DeviceIdentity {
  privateKey: Uint8Array
  publicKey: Uint8Array
}

export function deviceIdentityFromPrivateKey(privateKey: Uint8Array): DeviceIdentity {
  if (privateKey.length !== PRIVATE_KEY_BYTES) {
    throw new Error(`device private key must be ${PRIVATE_KEY_BYTES} bytes`)
  }
  return { privateKey, publicKey: ed.getPublicKey(privateKey) }
}

export function pairProofMessage(ticket: string): Uint8Array {
  return utf8ToBytes(`${PAIR_PROOF_PREFIX}${ticket}`)
}

export function signPairProof(privateKey: Uint8Array, ticket: string): Uint8Array {
  if (privateKey.length !== PRIVATE_KEY_BYTES) {
    throw new Error(`device private key must be ${PRIVATE_KEY_BYTES} bytes`)
  }
  return ed.sign(pairProofMessage(ticket), privateKey)
}

export function verifyPairProof(publicKey: Uint8Array, ticket: string, proof: Uint8Array): boolean {
  try {
    return ed.verify(proof, pairProofMessage(ticket), publicKey)
  } catch {
    return false
  }
}
