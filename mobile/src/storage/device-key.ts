import * as Crypto from 'expo-crypto'
import { base64Decode, base64Encode } from '../protocol/base64'
import {
  deviceIdentityFromPrivateKey,
  PRIVATE_KEY_BYTES,
  type DeviceIdentity,
} from '../protocol/device-key'
import { devicePrivateKeySecretName, loadSecret, saveSecret } from './secure'

export async function loadOrCreateDeviceIdentity(): Promise<DeviceIdentity> {
  const stored = await loadSecret(devicePrivateKeySecretName())
  if (stored !== null) {
    try {
      const privateKey = base64Decode(stored)
      if (privateKey.length === PRIVATE_KEY_BYTES) {
        return deviceIdentityFromPrivateKey(privateKey)
      }
    } catch {
      // Corrupt key material: generate a fresh device identity below.
    }
  }
  const privateKey = Crypto.getRandomBytes(PRIVATE_KEY_BYTES)
  const identity = deviceIdentityFromPrivateKey(privateKey)
  await saveSecret(devicePrivateKeySecretName(), base64Encode(privateKey))
  return identity
}
