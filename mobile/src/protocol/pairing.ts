import { bytesToUtf8 } from '@noble/hashes/utils'
import { base64UrlDecode } from './base64'

export type PairingErrorCode =
  | 'invalid_format'
  | 'unsupported_version'
  | 'expired'
  | 'insecure_endpoint'
  | 'missing_fingerprint'

export class PairingPayloadError extends Error {
  readonly code: PairingErrorCode

  constructor(code: PairingErrorCode, message: string) {
    super(message)
    this.name = 'PairingPayloadError'
    this.code = code
  }
}

export interface PairingPayload {
  version: number
  instanceId: string
  name?: string
  endpoints: string[]
  ticket: string
  expiresAt: number
  fingerprint: string
  apiVersion: number
}

const FINGERPRINT = /^sha256:[0-9a-f]{64}$/u

function unwrapPayload(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') throw new PairingPayloadError('invalid_format', 'Pairing payload is empty.')
  if (trimmed.startsWith('{')) return trimmed
  const match = /^icode:\/{0,2}pair\?(.+)$/iu.exec(trimmed)
  if (match) {
    const query = match[1] ?? ''
    for (const part of query.split('&')) {
      const index = part.indexOf('=')
      const key = decodeURIComponent(index === -1 ? part : part.slice(0, index))
      if (key !== 'p' && key !== 'payload') continue
      const value = index === -1 ? '' : decodeURIComponent(part.slice(index + 1))
      try {
        return bytesToUtf8(base64UrlDecode(value))
      } catch {
        throw new PairingPayloadError('invalid_format', 'Pairing link is malformed.')
      }
    }
  }
  throw new PairingPayloadError('invalid_format', 'This is not an iCode pairing code.')
}

function normalizeEndpoint(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PairingPayloadError('insecure_endpoint', 'Pairing endpoint is missing.')
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new PairingPayloadError('insecure_endpoint', 'Pairing endpoint is invalid.')
  }
  if (url.protocol !== 'https:') {
    throw new PairingPayloadError('insecure_endpoint', 'Pairing endpoints must use HTTPS.')
  }
  if (url.username !== '' || url.password !== '') {
    throw new PairingPayloadError('insecure_endpoint', 'Pairing endpoint must not contain credentials.')
  }
  return url.origin
}

export function parsePairingPayload(raw: string, now = Date.now()): PairingPayload {
  const jsonText = unwrapPayload(raw)
  let value: unknown
  try {
    value = JSON.parse(jsonText)
  } catch {
    throw new PairingPayloadError('invalid_format', 'Pairing payload JSON is invalid.')
  }
  if (value === null || typeof value !== 'object') {
    throw new PairingPayloadError('invalid_format', 'Pairing payload is invalid.')
  }
  const record = value as Record<string, unknown>
  if (record.v !== 1) {
    throw new PairingPayloadError('unsupported_version', 'Update the mobile app to pair with this desktop.')
  }
  const instanceId = typeof record.id === 'string' ? record.id.trim() : ''
  if (instanceId === '') {
    throw new PairingPayloadError('invalid_format', 'Pairing payload has no instance id.')
  }
  const ticket = typeof record.t === 'string' ? record.t.trim() : ''
  if (ticket === '') {
    throw new PairingPayloadError('invalid_format', 'Pairing payload has no pairing ticket.')
  }
  const expiresAt = typeof record.exp === 'number' ? record.exp : Number.NaN
  if (!Number.isFinite(expiresAt)) {
    throw new PairingPayloadError('invalid_format', 'Pairing payload has no expiry.')
  }
  if (expiresAt <= now) {
    throw new PairingPayloadError('expired', 'Pairing code expired. Generate a new code on the desktop.')
  }
  const fingerprint = typeof record.fp === 'string' ? record.fp.trim().toLowerCase() : ''
  if (!FINGERPRINT.test(fingerprint)) {
    throw new PairingPayloadError('missing_fingerprint', 'Pairing payload has no valid server key fingerprint.')
  }
  if (!Array.isArray(record.s) || record.s.length === 0) {
    throw new PairingPayloadError('invalid_format', 'Pairing payload has no endpoints.')
  }
  const endpoints = Array.from(new Set(record.s.map(normalizeEndpoint)))
  const apiVersion = typeof record.api === 'number' ? record.api : 0
  const name = typeof record.n === 'string' && record.n.trim() !== '' ? record.n.trim() : undefined
  return {
    version: 1,
    instanceId,
    ...(name === undefined ? {} : { name }),
    endpoints,
    ticket,
    expiresAt,
    fingerprint,
    apiVersion,
  }
}
