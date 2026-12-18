const PREFIX = 'icode.mobile.preview.'

export async function loadSecret(name: string): Promise<string | null> {
  try {
    return window.localStorage.getItem(`${PREFIX}${name}`)
  } catch {
    return null
  }
}

export async function saveSecret(name: string, value: string): Promise<void> {
  window.localStorage.setItem(`${PREFIX}${name}`, value)
}

export async function deleteSecret(name: string): Promise<void> {
  try {
    window.localStorage.removeItem(`${PREFIX}${name}`)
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
