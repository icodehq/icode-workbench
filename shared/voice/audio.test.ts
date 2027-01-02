import { afterEach, describe, expect, it, vi } from 'vitest'
import { VoiceMeterCapture, VoiceRecorderCapture } from './audio'
import { analyzePcm, audioBufferToPcm16k, resampleLinear } from './pcm'
import {
  createFakeAudioRuntime,
  createFakeMediaDevices,
  makeSilencePcm,
  makeSpeechPcm,
  waitForCondition,
} from './testing'

afterEach(() => {
  vi.restoreAllMocks()
})

function captureOptions(overrides: Partial<Parameters<typeof VoiceRecorderCapture.start>[0]> = {}) {
  const media = createFakeMediaDevices()
  const audio = createFakeAudioRuntime()
  return {
    media,
    audio,
    options: {
      mediaDevices: media,
      deviceId: '',
      runtime: audio,
      maxDurationMs: 60_000,
      onAutoStop: vi.fn(),
      ...overrides,
    },
  }
}

describe('pcm helpers', () => {
  it('detects speech, silence and too-short recordings', () => {
    const speech = analyzePcm(makeSpeechPcm(1))
    expect(speech.hasSpeech).toBe(true)
    expect(speech.durationMs).toBe(1000)
    expect(speech.rms).toBeGreaterThan(0.05)

    expect(analyzePcm(makeSilencePcm(1)).hasSpeech).toBe(false)
    expect(analyzePcm(makeSpeechPcm(0.1)).hasSpeech).toBe(false)
    expect(analyzePcm(new Float32Array(0)).hasSpeech).toBe(false)
    // A short loud phrase inside a long quiet clip still counts.
    const partly = new Float32Array(16000 * 2)
    partly.set(makeSpeechPcm(0.4), 16000)
    expect(analyzePcm(partly).hasSpeech).toBe(true)
  })

  it('mixes channels and resamples to 16 kHz mono', () => {
    const left = new Float32Array(48000).fill(0.5)
    const right = new Float32Array(48000).fill(-0.1)
    const pcm = audioBufferToPcm16k({
      numberOfChannels: 2,
      length: 48000,
      sampleRate: 48000,
      getChannelData: (channel) => (channel === 0 ? left : right),
    })
    expect(pcm.length).toBe(16000)
    expect(pcm[100]).toBeCloseTo(0.2, 4)

    const resampled = resampleLinear(new Float32Array([0, 1, 0]), 32000, 16000)
    expect(Array.from(resampled)).toEqual([0, 0])
    expect(resampleLinear(new Float32Array(0), 48000).length).toBe(0)
  })
})

describe('VoiceMeterCapture', () => {
  it('streams live levels, detects sound and releases the microphone on stop', async () => {
    const { media, audio, options } = captureOptions()
    audio.levelByte = 200
    const levels: number[] = []
    const capture = await VoiceMeterCapture.start({
      ...options,
      deviceId: 'mic-2',
      onLevel: (level) => levels.push(level),
    })
    expect(media.requests[0]?.audio).toMatchObject({ deviceId: { exact: 'mic-2' } })
    await waitForCondition(() => levels.length > 0)
    expect(levels[0]).toBeGreaterThan(0.5)
    const result = capture.stop()
    expect(result.hadSound).toBe(true)
    expect(result.peak).toBeGreaterThan(0.5)
    expect(result.fellBack).toBe(false)
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(audio.closedContexts).toBe(1)
  })

  it('reports silence and releases resources on cancel/auto-stop', async () => {
    const { media, audio, options } = captureOptions()
    const onAutoStop = vi.fn()
    audio.levelByte = 128
    const silent = await VoiceMeterCapture.start({ ...options, maxDurationMs: 20, onAutoStop })
    await waitForCondition(() => onAutoStop.mock.calls.length > 0)
    const result = silent.stop()
    expect(result.hadSound).toBe(false)
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)

    const second = captureOptions()
    const capture = await VoiceMeterCapture.start(second.options)
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    capture.cancel()
    expect(second.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(second.audio.closedContexts).toBe(1)
  })

  it('maps permission errors from getUserMedia', async () => {
    const { media, options } = captureOptions()
    media.getUserMediaImpl = async () => {
      const error = new Error('denied')
      error.name = 'NotAllowedError'
      throw error
    }
    await expect(VoiceMeterCapture.start(options)).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('VoiceRecorderCapture', () => {
  it('records, decodes to 16k PCM, detects speech and releases every track', async () => {
    const { media, audio, options } = captureOptions()
    audio.decodedPcm = makeSpeechPcm(1.2)
    const levels: number[] = []
    const capture = await VoiceRecorderCapture.start({
      ...options,
      deviceId: 'mic-1',
      onLevel: (level) => levels.push(level),
    })
    await waitForCondition(() => levels.length > 0)
    const result = await capture.stop()
    expect(result.hasSpeech).toBe(true)
    expect(result.durationMs).toBe(1200)
    expect(result.pcm.length).toBe(19200)
    expect(audio.recorders[0]?.stopCalls).toBe(1)
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(audio.closedContexts).toBe(1)
  })

  it('returns no speech for silent audio without throwing', async () => {
    const { audio, options } = captureOptions()
    audio.decodedPcm = makeSilencePcm(1)
    const capture = await VoiceRecorderCapture.start(options)
    const result = await capture.stop()
    expect(result.hasSpeech).toBe(false)
    expect(result.pcm.length).toBe(16000)
  })

  it('cancels without decoding and stops tracks', async () => {
    const { media, audio, options } = captureOptions()
    const capture = await VoiceRecorderCapture.start(options)
    capture.cancel()
    await expect(capture.stop()).rejects.toMatchObject({ code: 'cancelled' })
    expect(audio.recorders[0]?.state).toBe('inactive')
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(audio.closedContexts).toBe(1)
  })

  it('auto-stops at the configured limit', async () => {
    const { media, audio, options } = captureOptions({ maxDurationMs: 20 })
    const onAutoStop = vi.fn()
    captureOptions()
    const capture = await VoiceRecorderCapture.start({ ...options, onAutoStop })
    await waitForCondition(() => onAutoStop.mock.calls.length > 0)
    capture.cancel()
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(audio.decodedPcm.length).toBeGreaterThan(0)
  })

  it('fails with unsupported when MediaRecorder is unavailable', async () => {
    const { audio, options } = captureOptions()
    audio.createMediaRecorder = () => null
    await expect(VoiceRecorderCapture.start(options)).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('maps decode failures to a transcribe error and still cleans up', async () => {
    const { media, audio, options } = captureOptions()
    audio.decodeError = new Error('bad codec')
    const capture = await VoiceRecorderCapture.start(options)
    await expect(capture.stop()).rejects.toMatchObject({ code: 'transcribe-failed' })
    expect(media.allTracks.every((track) => track.stopped)).toBe(true)
  })
})
