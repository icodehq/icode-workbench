import { VoiceError, type VoiceDevice } from './types'

export interface MediaDeviceInfoLike {
  deviceId?: string
  kind?: string
  label?: string
}

export interface MediaDevicesLike {
  enumerateDevices?: () => Promise<MediaDeviceInfoLike[]>
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export interface MicrophoneStreamResult {
  stream: MediaStream
  fellBack: boolean
}

function errorName(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'name' in error) {
    return String((error as { name?: unknown }).name ?? '')
  }
  return ''
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export function isPermissionDeniedError(error: unknown): boolean {
  return ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(errorName(error))
}

export function isNoDeviceError(error: unknown): boolean {
  return ['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(errorName(error))
}

export function isDeviceBusyError(error: unknown): boolean {
  return ['NotReadableError', 'TrackStartError', 'AbortError'].includes(errorName(error))
}

/** Map a getUserMedia failure onto the UI's stable error codes. */
export function mapMediaError(error: unknown): VoiceError {
  if (error instanceof VoiceError) return error
  const name = errorName(error)
  if (['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(name)) {
    return new VoiceError('permission-denied', 'Microphone access was denied.', { cause: error })
  }
  if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name)) {
    return new VoiceError('no-device', 'No microphone was found.', { cause: error })
  }
  if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(name)) {
    return new VoiceError('device-busy', 'The microphone is in use by another application.', { cause: error })
  }
  if (name === 'TypeError') {
    return new VoiceError('no-device', 'No microphone was found.', { cause: error })
  }
  return new VoiceError('unknown', errorMessage(error) || 'Microphone access failed.', { cause: error })
}

/** Normalize enumerateDevices() audio inputs into the UI's stable list. */
export function toVoiceDevices(infos: readonly MediaDeviceInfoLike[]): VoiceDevice[] {
  const devices: VoiceDevice[] = []
  for (const info of infos) {
    if (info.kind !== 'audioinput') continue
    const deviceId = typeof info.deviceId === 'string' ? info.deviceId : ''
    if (deviceId === '' || deviceId === 'default') continue
    devices.push({
      deviceId,
      label: typeof info.label === 'string' ? info.label.trim() : '',
      index: devices.length,
    })
  }
  return devices
}

export async function listAudioInputDevices(
  mediaDevices: MediaDevicesLike | null | undefined,
): Promise<VoiceDevice[]> {
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') return []
  try {
    return toVoiceDevices(await mediaDevices.enumerateDevices())
  } catch {
    return []
  }
}

/**
 * Resolve a saved device selection against the current device list. A saved
 * device that disappeared falls back to the system default.
 */
export function resolveDeviceSelection(
  devices: readonly VoiceDevice[],
  savedDeviceId: string,
): { deviceId: string; fellBack: boolean } {
  if (savedDeviceId === '') return { deviceId: '', fellBack: false }
  if (devices.some((device) => device.deviceId === savedDeviceId)) {
    return { deviceId: savedDeviceId, fellBack: false }
  }
  return { deviceId: '', fellBack: true }
}

/** Label used in selects and notices; unlabeled devices get a numbered placeholder. */
export function voiceDeviceLabel(
  device: VoiceDevice,
  translate: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (device.label !== '') return device.label
  return translate('Microphone {index}', { index: device.index + 1 })
}

export function microphoneAudioConstraints(deviceId: string): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  }
  if (deviceId === '') return base
  return { ...base, deviceId: { exact: deviceId } }
}

/**
 * Open a microphone stream. A missing/removed selected device falls back to
 * the system default instead of failing the whole voice input.
 */
export async function openMicrophoneStream(
  mediaDevices: MediaDevicesLike | null | undefined,
  deviceId: string,
): Promise<MicrophoneStreamResult> {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw new VoiceError('unsupported', 'Microphone access is unavailable.')
  }
  const audioBase: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  }
  if (deviceId === '') {
    try {
      return { stream: await mediaDevices.getUserMedia({ audio: audioBase, video: false }), fellBack: false }
    } catch (error) {
      throw mapMediaError(error)
    }
  }
  try {
    const stream = await mediaDevices.getUserMedia({
      audio: { ...audioBase, deviceId: { exact: deviceId } },
      video: false,
    })
    return { stream, fellBack: false }
  } catch (error) {
    const name = errorName(error)
    if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw mapMediaError(error)
    try {
      return { stream: await mediaDevices.getUserMedia({ audio: audioBase, video: false }), fellBack: true }
    } catch (fallbackError) {
      throw mapMediaError(fallbackError)
    }
  }
}

/** Stop every track on a MediaStream, tolerating partially mocked streams. */
export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (stream === null || stream === undefined) return
  try {
    const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : []
    for (const track of tracks) {
      try {
        track.stop()
      } catch {
        // Best effort.
      }
    }
  } catch {
    // Best effort.
  }
}
