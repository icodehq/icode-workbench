import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

let configured = false
let granted = false

export function configureNotifications(): void {
  if (configured) return
  configured = true
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  })
  void Notifications.getPermissionsAsync()
    .then((status) => {
      granted = status.granted
    })
    .catch(() => undefined)
}

export async function refreshNotificationPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  try {
    const status = await Notifications.getPermissionsAsync()
    granted = status.granted
    if (status.granted) return 'granted'
    return status.canAskAgain ? 'undetermined' : 'denied'
  } catch {
    return 'denied'
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  configureNotifications()
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('attention', {
        name: 'Attention',
        importance: Notifications.AndroidImportance.DEFAULT,
      })
    }
    const current = await Notifications.getPermissionsAsync()
    const status = current.granted ? current : await Notifications.requestPermissionsAsync()
    granted = status.granted
    return status.granted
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
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data },
      trigger: null,
    })
  } catch {
    // Local notifications are best effort.
  }
}

export function onNotificationTap(handler: (data: Record<string, unknown>) => void): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data
    if (data !== null && typeof data === 'object') {
      handler(data as Record<string, unknown>)
    }
  })
  return () => subscription.remove()
}
