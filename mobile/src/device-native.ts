import { requireNativeModule } from 'expo-modules-core'

export type NotificationData = Record<string, string>

export interface IcodeDeviceNative {
  showNotification(title: string, body: string, data: NotificationData): Promise<void>
  getInitialNotification(): Promise<NotificationData | null>
  scanQr(): Promise<string | null>
  addListener(
    eventName: 'onNotification',
    listener: (data: NotificationData) => void,
  ): { remove(): void }
}

let nativeModule: IcodeDeviceNative | null = null

/** Android-only helpers implemented in modules/icode-device (no GMS dependencies). */
export function deviceNative(): IcodeDeviceNative {
  if (nativeModule === null) {
    nativeModule = requireNativeModule<IcodeDeviceNative>('IcodeDevice')
  }
  return nativeModule
}
