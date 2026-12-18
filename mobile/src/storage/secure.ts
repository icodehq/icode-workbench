import * as SecureStore from 'expo-secure-store'

const PREFIX = 'icode.mobile.'

function key(name: string): string {
  return `${PREFIX}${name}`
}

export async function loadSecret(name: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key(name))
  } catch {
    return null
  }
}

export async function saveSecret(name: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key(name), value)
}

export async function deleteSecret(name: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key(name))
  } catch {
    // Best-effort cleanup.
  }
}

export function deviceTokenSecretName(instanceId: string): string {
  return `token.${instanceId}`
}

export function devicePrivateKeySecretName(): string {
  return 'device.privateKey'
}
