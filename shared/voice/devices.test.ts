import { describe, expect, it, vi } from 'vitest'
import {
  listAudioInputDevices,
  mapMediaError,
  microphoneAudioConstraints,
  openMicrophoneStream,
  resolveDeviceSelection,
  toVoiceDevices,
  voiceDeviceLabel,
} from './devices'
import { createFakeMediaDevices, type FakeTrack } from './testing'

function domError(name: string): Error & { name: string } {
  const error = new Error(name)
  error.name = name
  return error
}

describe('voice devices', () => {
  it('enumerates audio inputs, skipping the pseudo default and empty ids', () => {
    const devices = toVoiceDevices([
      { kind: 'audioinput', deviceId: 'default', label: 'Default' },
      { kind: 'audioinput', deviceId: 'mic-1', label: '  ' },
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Camera' },
      { kind: 'audioinput', deviceId: 'mic-2', label: 'USB Mic' },
      { kind: 'audioinput', deviceId: '', label: 'Broken' },
      { kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' },
    ])
    expect(devices).toEqual([
      { deviceId: 'mic-1', label: '', index: 0 },
      { deviceId: 'mic-2', label: 'USB Mic', index: 1 },
    ])
    const t = (key: string, params?: Record<string, string | number>) =>
      key.replace('{index}', String(params?.index ?? ''))
    expect(voiceDeviceLabel(devices[0]!, t)).toBe('Microphone 1')
    expect(voiceDeviceLabel(devices[1]!, t)).toBe('USB Mic')
  })

  it('returns an empty list when enumerateDevices is missing or throws', async () => {
    expect(await listAudioInputDevices(null)).toEqual([])
    expect(await listAudioInputDevices({ enumerateDevices: async () => { throw new Error('nope') } })).toEqual([])
    const media = createFakeMediaDevices()
    expect(await listAudioInputDevices(media)).toHaveLength(2)
  })

  it('falls back to the system default when a saved device disappears', () => {
    const devices = toVoiceDevices([
      { kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in' },
      { kind: 'audioinput', deviceId: 'mic-2', label: 'USB' },
    ])
    expect(resolveDeviceSelection(devices, '')).toEqual({ deviceId: '', fellBack: false })
    expect(resolveDeviceSelection(devices, 'mic-2')).toEqual({ deviceId: 'mic-2', fellBack: false })
    expect(resolveDeviceSelection(devices, 'gone')).toEqual({ deviceId: '', fellBack: true })
    expect(resolveDeviceSelection(devices, 'gone')).toEqual({ deviceId: '', fellBack: true })
  })

  it('requests mono audio with browser processing and an exact selected device', () => {
    expect(microphoneAudioConstraints('')).toEqual({
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    })
    expect(microphoneAudioConstraints('mic-2')).toMatchObject({
      channelCount: 1,
      deviceId: { exact: 'mic-2' },
    })
  })

  it('opens the selected device with audio-only constraints', async () => {
    const media = createFakeMediaDevices()
    const result = await openMicrophoneStream(media, 'mic-2')
    expect(result.fellBack).toBe(false)
    expect(media.requests).toHaveLength(1)
    expect(media.requests[0]?.video).toBe(false)
    expect(media.requests[0]?.audio).toMatchObject({
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { exact: 'mic-2' },
    })
    for (const track of result.stream.getTracks() as unknown as FakeTrack[]) track.stop()
  })

  it('falls back to the system default on OverconstrainedError and NotFoundError', async () => {
    for (const name of ['OverconstrainedError', 'NotFoundError']) {
      const media = createFakeMediaDevices()
      media.getUserMediaImpl = async (constraints) => {
        const audio = constraints.audio as MediaTrackConstraints
        if (audio.deviceId !== undefined) throw domError(name)
        const track: FakeTrack = { stopped: false, stop() { this.stopped = true } }
        return { getTracks: () => [track] } as unknown as MediaStream
      }
      const result = await openMicrophoneStream(media, 'gone')
      expect(result.fellBack).toBe(true)
      expect(media.requests).toHaveLength(2)
      expect((media.requests[1]?.audio as MediaTrackConstraints).deviceId).toBeUndefined()
    }
  })

  it('does not fall back when access is denied and maps errors', async () => {
    const media = createFakeMediaDevices()
    media.getUserMediaImpl = async () => { throw domError('NotAllowedError') }
    await expect(openMicrophoneStream(media, 'mic-1')).rejects.toMatchObject({ code: 'permission-denied' })
    expect(media.requests).toHaveLength(1)

    media.getUserMediaImpl = async () => { throw domError('NotReadableError') }
    await expect(openMicrophoneStream(media, '')).rejects.toMatchObject({ code: 'device-busy' })

    media.getUserMediaImpl = async () => { throw domError('NotFoundError') }
    await expect(openMicrophoneStream(media, '')).rejects.toMatchObject({ code: 'no-device' })

    media.getUserMediaImpl = async () => { throw new TypeError('bad') }
    await expect(openMicrophoneStream(media, '')).rejects.toMatchObject({ code: 'no-device' })

    await expect(openMicrophoneStream(null, '')).rejects.toMatchObject({ code: 'unsupported' })
    expect(mapMediaError(domError('SecurityError')).code).toBe('permission-denied')
    expect(mapMediaError(new Error('weird')).code).toBe('unknown')
  })

  it('notifies devicechange listeners through the fake enumerator', () => {
    const media = createFakeMediaDevices()
    const listener = vi.fn()
    media.addEventListener?.('devicechange', listener)
    media.emitDeviceChange()
    expect(listener).toHaveBeenCalledTimes(1)
    media.removeEventListener?.('devicechange', listener)
    media.emitDeviceChange()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
