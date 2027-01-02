import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { parsePairingPayload } from '../protocol/pairing'
import { saveSecret, deviceTokenSecretName } from '../storage/secure'
import type { PairedHost } from '../storage/catalog'
import { loadOrCreateDeviceIdentity } from '../storage/device-key'
import { claimDevice } from '../transport/claim'
import { nativeTransport } from '../transport/native'
import type { Transport } from '../transport/types'

export interface PairingProgress {
  stage: string
}

export interface PairingResult {
  host: PairedHost
  endpoint: string
}

function defaultDeviceName(): string {
  const name = Constants.deviceName
  if (typeof name === 'string' && name.trim() !== '') return name.trim()
  return Platform.OS === 'ios' ? 'iPhone' : 'Android device'
}

function appVersion(): string {
  return Constants.expoConfig?.version ?? '0.107.5'
}

export async function completePairing(
  rawPayload: string,
  options: { transport?: Transport; onStage?: (stage: string) => void } = {},
): Promise<PairingResult> {
  const transport = options.transport ?? nativeTransport
  const report = options.onStage ?? (() => undefined)
  report('Validating pairing code…')
  const payload = parsePairingPayload(rawPayload)
  report('Preparing this device…')
  const identity = await loadOrCreateDeviceIdentity()
  report('Pairing with desktop…')
  const claimed = await claimDevice(
    payload,
    identity,
    { deviceName: defaultDeviceName(), platform: Platform.OS, appVersion: appVersion() },
    transport,
  )
  report('Saving credentials…')
  await saveSecret(deviceTokenSecretName(claimed.instanceId), claimed.deviceToken)
  const host: PairedHost = {
    instanceId: claimed.instanceId,
    name: claimed.name || payload.name || new URL(claimed.endpoint).hostname,
    endpoints: payload.endpoints.map((url) => ({ name: new URL(url).host, url })),
    fingerprint: payload.fingerprint,
    deviceId: claimed.deviceId,
    addedAt: new Date().toISOString(),
    lastConnectedAt: new Date().toISOString(),
  }
  return { host, endpoint: claimed.endpoint }
}
