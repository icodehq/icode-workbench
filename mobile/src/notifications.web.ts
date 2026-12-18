export function configureNotifications(): void {
  // Local notifications are native-only in Phase 3.
}

export async function refreshNotificationPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  return 'denied'
}

export async function requestNotificationPermission(): Promise<boolean> {
  return false
}

export async function notifyLocal(
  _title: string,
  _body: string,
  _data: Record<string, string>,
): Promise<void> {
  // No-op in the web preview.
}

export function onNotificationTap(_handler: (data: Record<string, unknown>) => void): () => void {
  return () => undefined
}
