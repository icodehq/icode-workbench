import { base64Encode } from '../protocol/base64'
import { signPairProof, type DeviceIdentity } from '../protocol/device-key'
import { parsePairingPayload, PairingPayloadError, type PairingPayload } from '../protocol/pairing'
import { parseApiError, HostUnreachableError } from './errors'
import type { Transport } from './types'

export interface DeviceInfo {
  deviceName: string
  platform: string
  appVersion: string
}

export interface ClaimSuccess {
  endpoint: string
  deviceToken: string
  deviceId: string
  instanceId: string
  apiVersion: number
  name: string
}

export class ClaimError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ClaimError'
    this.code = code
  }
}

interface ClaimResponse {
  deviceId?: string
  deviceToken?: string
  instanceId?: string
  apiVersion?: number
  name?: string
  error?: { code?: string; message?: string }
}

export async function claimDevice(
  payload: PairingPayload | string,
  identity: DeviceIdentity,
  info: DeviceInfo,
  transport: Transport,
): Promise<ClaimSuccess> {
  const parsed = typeof payload === 'string' ? parsePairingPayload(payload) : payload
  const proof = base64Encode(signPairProof(identity.privateKey, parsed.ticket))
  const body = JSON.stringify({
    ticket: parsed.ticket,
    deviceName: info.deviceName,
    platform: info.platform,
    appVersion: info.appVersion,
    publicKey: base64Encode(identity.publicKey),
    proof,
  })
  const failures: string[] = []
  for (const endpoint of parsed.endpoints) {
    let response
    try {
      response = await transport.request({
        url: `${endpoint}/m/pair/claim`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body,
        fingerprint: parsed.fingerprint,
        timeoutMs: 15000,
      })
    } catch (cause) {
      failures.push(cause instanceof Error ? cause.message : String(cause))
      continue
    }
    if (response.status === 200) {
      const result = parseClaimResponse(response.body)
      if (result.instanceId !== parsed.instanceId) {
        throw new ClaimError('instance_mismatch', 'This desktop does not match the pairing code.')
      }
      return {
        endpoint,
        deviceToken: result.deviceToken,
        deviceId: result.deviceId,
        instanceId: result.instanceId,
        apiVersion: result.apiVersion,
        name: result.name ?? parsed.name ?? new URL(endpoint).hostname ?? 'iCode desktop',
      }
    }
    const error = parseApiError(response)
    if (response.status >= 400 && response.status < 500) {
      throw new ClaimError(error.code, error.message)
    }
    failures.push(error.message)
  }
  const lastFailure = failures[failures.length - 1] ?? ''
  if (/fingerprint mismatch/i.test(lastFailure)) {
    throw new HostUnreachableError(
      'Could not reach the desktop. The desktop security key does not match this pairing code.',
    )
  }
  throw new HostUnreachableError(
    failures.length > 0
      ? `Could not reach the desktop. ${lastFailure}`.trim()
      : undefined,
  )
}

function parseClaimResponse(body: string): Required<Pick<ClaimResponse, 'deviceId' | 'deviceToken' | 'instanceId'>> & {
  apiVersion: number
  name?: string
} {
  let value: ClaimResponse
  try {
    value = JSON.parse(body) as ClaimResponse
  } catch {
    throw new ClaimError('invalid_response', 'Desktop returned an invalid pairing response.')
  }
  if (
    typeof value.deviceId !== 'string' || value.deviceId === ''
    || typeof value.deviceToken !== 'string' || value.deviceToken === ''
    || typeof value.instanceId !== 'string' || value.instanceId === ''
  ) {
    throw new ClaimError('invalid_response', 'Desktop returned an incomplete pairing response.')
  }
  return {
    deviceId: value.deviceId,
    deviceToken: value.deviceToken,
    instanceId: value.instanceId,
    apiVersion: typeof value.apiVersion === 'number' ? value.apiVersion : 0,
    ...(typeof value.name === 'string' && value.name !== '' ? { name: value.name } : {}),
  }
}

export { PairingPayloadError }
