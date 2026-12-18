import * as Haptics from 'expo-haptics'
import { Platform } from 'react-native'

const supported = Platform.OS === 'ios' || Platform.OS === 'android'

function run(action: () => Promise<void>): void {
  if (!supported) return
  void action().catch(() => undefined)
}

/** A detent ticked — segmented control, picker, theme change. */
export function selectionHaptic(): void {
  run(() => Haptics.selectionAsync())
}

/** Something committed — pairing succeeded, a host connected. */
export function successHaptic(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
}

/** Something failed — pairing rejected, connection error. */
export function errorHaptic(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error))
}

/** A physical press or destructive action. */
export function impactHaptic(style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light): void {
  run(() => Haptics.impactAsync(style))
}
