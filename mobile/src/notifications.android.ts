import { PermissionsAndroid, Platform } from 'react-native'
import { deviceNative } from './device-native'

type PermissionState = 'granted' | 'denied' | 'undetermined'

let configured = false
let granted = false
let asked = false

function apiLevel(): number {
  return typeof Platform.Version === 'number'
    ? Platform.Version
    : Number.parseInt(String(Platform.Version), 10)
}

async function checkPermission(): Promise<boolean> {
  if (apiLevel() < 33) return true
  try {
    return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
  } catch {
    return false
  }
}

export function configureNotifications(): void {
  if (configured) return
  configured = true
  void checkPermission()
    .then((ok) => {
      granted = ok
    })
    .catch(() => undefined)
}

export async function refreshNotificationPermission(): Promise<PermissionState> {
  const ok = await checkPermission()
  granted = ok
  if (ok) return 'granted'
  return asked ? 'denied' : 'undetermined'
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (apiLevel() < 33) {
    granted = true
    return true
  }
  try {
    asked = true
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
    granted = result === PermissionsAndroid.RESULTS.GRANTED
    return granted
  } catch {
    return false
  }
}

export async function notifyLocal(
  title: string,
  body: string,
  data: Record<string, string>,
): Promise<void> {
  if (!granted) return
  try {
    await deviceNative().showNotification(title, body, data)
  } catch {
    // Local notifications are best effort.
  }
}

export function onNotificationTap(handler: (data: Record<string, unknown>) => void): () => void {
  const subscription = deviceNative().addListener('onNotification', (data) => {
    handler(data)
  })
  void deviceNative()
    .getInitialNotification()
    .then((data) => {
      if (data !== null) handler(data)
    })
    .catch(() => undefined)
  return () => subscription.remove()
}
