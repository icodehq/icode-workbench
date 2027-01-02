import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  VoiceError,
  type VoiceMeterSession,
  type VoiceResult,
  type VoiceSession,
} from './types'
import {
  createFakeBridge,
  createFakeEngine,
  createFakeMediaDevices,
  createFakeAudioRuntime,
  createVoiceTestHarness,
  makeSilencePcm,
  makeSpeechPcm,
  makeVoiceModelStatus,
  waitForCondition,
  type FakeMediaDevices,
  type FakeTrack,
} from './testing'

afterEach(() => {
  vi.restoreAllMocks()
})

function domError(name: string): Error & { name: string } {
  const error = new Error(name)
  error.name = name
  return error
}

interface StartedSession {
  session: VoiceSession
  phases: string[]
  errors: VoiceError[]
  results: VoiceResult[]
  fallback: number
}

async function startSession(
  harness: Awaited<ReturnType<typeof createVoiceTestHarness>>,
  options: {
    owner?: 'composer' | 'settings-model'
    deviceId?: string
    language?: 'auto' | 'zh' | 'en'
    maxDurationMs?: number
  } = {},
): Promise<StartedSession> {
  const phases: string[] = []
  const errors: VoiceError[] = []
  const results: VoiceResult[] = []
  let fallback = 0
  const session = harness.controller.startVoice(options.owner ?? 'composer', {
    deviceId: options.deviceId ?? '',
    language: options.language ?? 'zh',
    maxDurationMs: options.maxDurationMs,
    callbacks: {
      onPhase: (phase) => phases.push(phase),
      onError: (error) => errors.push(error),
      onResult: (result) => results.push(result),
      onFallback: () => { fallback += 1 },
    },
  })
  await waitForCondition(() => phases.includes('recording') || errors.length > 0)
  return { session, phases, errors, results, get fallback() { return fallback } }
}

function fallbackMedia(): FakeMediaDevices {
  const media = createFakeMediaDevices()
  media.getUserMediaImpl = async (constraints) => {
    const audio = constraints.audio as MediaTrackConstraints
    if (audio.deviceId !== undefined) throw domError('OverconstrainedError')
    const track: FakeTrack = { stopped: false, stop() { this.stopped = true } }
    media.allTracks.push(track)
    return { getTracks: () => [track] } as unknown as MediaStream
  }
  return media
}

describe('VoiceController model management', () => {
  it('loads status, forwards bridge events and delegates download actions', async () => {
    const bridge = createFakeBridge(makeVoiceModelStatus({ phase: 'not-downloaded' }))
    const harness = createVoiceTestHarness({ bridge })
    await harness.ready
    expect(harness.controller.getModelStatus()?.phase).toBe('not-downloaded')
    const listener = vi.fn()
    harness.controller.subscribeModel(listener)

    bridge.downloadImpl = async () => {
      bridge.emit(makeVoiceModelStatus({ phase: 'downloading', downloadedBytes: 2048, percent: 50 }))
      const ready = makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })
      bridge.emit(ready)
      return ready
    }
    const result = await harness.controller.downloadModel()
    expect(result?.phase).toBe('ready')
    expect(bridge.downloadCalls).toBe(1)
    expect(harness.controller.getModelStatus()?.phase).toBe('ready')
    expect(listener).toHaveBeenCalled()

    bridge.cancelImpl = async () => {
      const reset = makeVoiceModelStatus({ phase: 'not-downloaded' })
      bridge.emit(reset)
      return reset
    }
    expect((await harness.controller.cancelDownload())?.phase).toBe('not-downloaded')
    expect(bridge.cancelCalls).toBe(1)

    bridge.removeImpl = async () => {
      const reset = makeVoiceModelStatus({ phase: 'not-downloaded' })
      bridge.emit(reset)
      return reset
    }
    expect((await harness.controller.removeModel())?.phase).toBe('not-downloaded')
    expect(bridge.removeCalls).toBe(1)
    bridge.emit(makeVoiceModelStatus({ phase: 'update-required' }))
    expect(harness.controller.getModelStatus()?.phase).toBe('update-required')

    bridge.downloadImpl = async () => { throw new Error('ipc down') }
    await expect(harness.controller.downloadModel()).rejects.toMatchObject({ code: 'download-failed' })
  })

  it('disposes the engine and fails the active transcription when the model leaves ready', async () => {
    const bridge = createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    const engine = createFakeEngine({ manual: true })
    const harness = createVoiceTestHarness({ bridge, engine })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => engine.pending.length === 1)
    expect(harness.controller.getActiveOwner()).toBe('composer')
    bridge.emit(makeVoiceModelStatus({ phase: 'not-downloaded' }))
    await waitForCondition(() => started.errors.length === 1)
    expect(engine.disposeCalls).toBeGreaterThanOrEqual(1)
    expect(started.errors[0]?.code).toBe('transcribe-failed')
    expect(harness.controller.getActiveOwner()).toBeNull()
  })
})

describe('VoiceController device test', () => {
  it('opens the selected device, streams levels and resolves with sound detection', async () => {
    const audio = createFakeAudioRuntime()
    audio.levelByte = 200
    const harness = createVoiceTestHarness({ audio, deviceTestDurationMs: 120 })
    await harness.ready
    const levels: number[] = []
    const session = harness.controller.startMeter('settings-device', {
      deviceId: 'mic-2',
      durationMs: 120,
      onLevel: (level) => levels.push(level),
    })
    expect(harness.controller.getActiveOwner()).toBe('settings-device')
    await waitForCondition(() => levels.length > 0)
    expect(levels[levels.length - 1]).toBeGreaterThan(0.5)
    const result = await session.result
    expect(result.hadSound).toBe(true)
    expect(result.fellBack).toBe(false)
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(harness.audio.closedContexts).toBe(1)
    expect(harness.media.requests[0]?.audio).toMatchObject({ deviceId: { exact: 'mic-2' } })
  })

  it('reports silence, maps errors and releases the microphone', async () => {
    const silent = createVoiceTestHarness({ deviceTestDurationMs: 40 })
    silent.audio.levelByte = 128
    await silent.ready
    const result = await silent.controller.startMeter('settings-device', { deviceId: '', durationMs: 40 }).result
    expect(result.hadSound).toBe(false)
    expect(silent.media.allTracks.every((track) => track.stopped)).toBe(true)

    const denied = createVoiceTestHarness()
    await denied.ready
    denied.media.getUserMediaImpl = async () => { throw domError('NotAllowedError') }
    await expect(denied.controller.startMeter('settings-device', { deviceId: '' }).result)
      .rejects.toMatchObject({ code: 'permission-denied' })
    expect(denied.controller.getActiveOwner()).toBeNull()

    const missing = createVoiceTestHarness()
    await missing.ready
    missing.media.getUserMediaImpl = async () => { throw domError('NotFoundError') }
    await expect(missing.controller.startMeter('settings-device', { deviceId: '' }).result)
      .rejects.toMatchObject({ code: 'no-device' })
    expect(missing.controller.getActiveOwner()).toBeNull()
  })

  it('supports stop, cancel, fallback and single-session mutex', async () => {
    const audio = createFakeAudioRuntime()
    audio.levelByte = 200
    const harness = createVoiceTestHarness({ audio, deviceTestDurationMs: 5000 })
    await harness.ready
    const levels: number[] = []
    const session: VoiceMeterSession = harness.controller.startMeter('settings-device', {
      deviceId: '',
      onLevel: (level) => levels.push(level),
    })
    expect(() => harness.controller.startVoice('composer', { deviceId: '', language: 'auto' }))
      .toThrowError(VoiceError)
    try {
      harness.controller.startVoice('composer', { deviceId: '', language: 'auto' })
    } catch (error) {
      expect((error as VoiceError).code).toBe('busy')
    }
    await waitForCondition(() => levels.length > 0)
    session.stop()
    const result = await session.result
    expect(result.hadSound).toBe(true)
    expect(harness.controller.getActiveOwner()).toBeNull()

    const cancelHarness = createVoiceTestHarness({ deviceTestDurationMs: 5000 })
    await cancelHarness.ready
    const cancelled = cancelHarness.controller.startMeter('settings-device', { deviceId: '' })
    await waitForCondition(() => cancelHarness.media.requests.length > 0)
    cancelled.cancel()
    await expect(cancelled.result).rejects.toMatchObject({ code: 'cancelled' })
    await waitForCondition(() => cancelHarness.media.allTracks.length > 0 && cancelHarness.media.allTracks.every((track) => track.stopped))
    expect(cancelHarness.controller.getActiveOwner()).toBeNull()

    const fallback = createVoiceTestHarness({ media: fallbackMedia(), deviceTestDurationMs: 40 })
    await fallback.ready
    fallback.audio.levelByte = 200
    const fallbackResult = await fallback.controller.startMeter('settings-device', { deviceId: 'gone', durationMs: 40 }).result
    expect(fallbackResult.fellBack).toBe(true)
    expect(fallback.media.requests).toHaveLength(2)
  })
})

describe('VoiceController voice sessions', () => {
  it('records, transcribes, returns result metadata and releases everything', async () => {
    const engine = createFakeEngine({ resultText: '你好 world', inferenceMs: 420 })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    const started = await startSession(harness, { language: 'zh', deviceId: 'mic-1' })
    expect(started.phases).toContain('requesting')
    expect(started.phases).toContain('recording')
    expect(harness.controller.getActiveOwner()).toBe('composer')
    started.session.stop()
    await waitForCondition(() => started.results.length === 1)
    expect(started.results[0]).toMatchObject({
      text: '你好 world',
      durationMs: 420,
      inferenceMs: 420,
      audioSeconds: 1,
      device: 'wasm',
    })
    expect(started.phases).toContain('transcribing')
    expect(engine.requests).toHaveLength(1)
    expect(engine.requests[0]?.language).toBe('zh')
    expect(engine.requests[0]?.modelId).toBe('whisper-base')
    expect(engine.requests[0]?.dtypes).toEqual({ wasm: 'q8', webgpu: 'fp16' })
    expect(engine.requests[0]?.pcm.length).toBe(16000)
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(harness.audio.closedContexts).toBe(1)
    expect(harness.media.requests[0]?.audio).toMatchObject({ deviceId: { exact: 'mic-1' } })
  })

  it('auto-stops at the max duration', async () => {
    const harness = createVoiceTestHarness({ recordingMaxDurationMs: 30 })
    await harness.ready
    const started = await startSession(harness, { maxDurationMs: 30 })
    await waitForCondition(() => started.results.length === 1 || started.errors.length === 1)
    expect(harness.engine.requests).toHaveLength(1)
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('cancels recording without calling the engine and releases tracks', async () => {
    const harness = createVoiceTestHarness()
    await harness.ready
    const started = await startSession(harness)
    started.session.cancel()
    expect(started.phases[started.phases.length - 1]).toBe('cancelled')
    expect(harness.engine.requests).toHaveLength(0)
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(harness.audio.closedContexts).toBe(1)
  })

  it('rejects silence and too-short recordings without invoking the model', async () => {
    const silence = createVoiceTestHarness()
    silence.audio.decodedPcm = makeSilencePcm(1)
    await silence.ready
    const first = await startSession(silence)
    first.session.stop()
    await waitForCondition(() => first.errors.length === 1)
    expect(first.errors[0]?.code).toBe('no-speech')
    expect(silence.engine.requests).toHaveLength(0)
    expect(first.session.canRetry()).toBe(false)
    expect(silence.controller.getActiveOwner()).toBeNull()

    const short = createVoiceTestHarness()
    short.audio.decodedPcm = makeSpeechPcm(0.1)
    await short.ready
    const second = await startSession(short)
    second.session.stop()
    await waitForCondition(() => second.errors.length === 1)
    expect(second.errors[0]?.code).toBe('no-speech')
    expect(short.engine.requests).toHaveLength(0)
    expect(short.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('maps permission-denied and no-device errors', async () => {
    const denied = createVoiceTestHarness()
    await denied.ready
    denied.media.getUserMediaImpl = async () => { throw domError('NotAllowedError') }
    const first = await startSession(denied)
    expect(first.errors[0]?.code).toBe('permission-denied')
    expect(denied.controller.getActiveOwner()).toBeNull()
    expect(first.phases).toContain('error')

    const missing = createVoiceTestHarness()
    await missing.ready
    missing.media.getUserMediaImpl = async () => { throw domError('NotFoundError') }
    const second = await startSession(missing)
    expect(second.errors[0]?.code).toBe('no-device')
    expect(missing.controller.getActiveOwner()).toBeNull()
  })

  it('falls back to the system default when the saved device disappeared', async () => {
    const media = fallbackMedia()
    const harness = createVoiceTestHarness({ media })
    await harness.ready
    const started = await startSession(harness, { deviceId: 'gone' })
    expect(started.fallback).toBe(1)
    expect(media.requests).toHaveLength(2)
    started.session.stop()
    await waitForCondition(() => started.results.length === 1)
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('retries a failed transcription with the same in-memory audio and releases the claim on errors', async () => {
    const engine = createFakeEngine({
      failNext: new VoiceError('transcribe-failed', 'worker crashed'),
      resultText: 'recovered',
    })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => started.errors.length === 1)
    expect(started.errors[0]?.code).toBe('transcribe-failed')
    expect(started.session.canRetry()).toBe(true)
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(started.session.retry()).toBe(true)
    await waitForCondition(() => started.results.length === 1)
    expect(started.results[0]?.text).toBe('recovered')
    expect(engine.requests).toHaveLength(2)
    expect(engine.requests[0]?.pcm.length).toBe(engine.requests[1]?.pcm.length)
    expect(harness.controller.getActiveOwner()).toBeNull()
  })

  it('refuses retry while another voice session is active', async () => {
    const engine = createFakeEngine({ failNext: new VoiceError('timeout', 'timed out') })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => started.errors.length === 1)
    expect(started.errors[0]?.code).toBe('timeout')
    const other = harness.controller.startMeter('settings-device', { deviceId: '', durationMs: 5000 })
    expect(started.session.retry()).toBe(false)
    expect(started.errors[started.errors.length - 1]?.code).toBe('busy')
    other.cancel()
    await expect(other.result).rejects.toMatchObject({ code: 'cancelled' })
    await waitForCondition(() => harness.media.allTracks.every((track) => track.stopped))
  })

  it('cancels an in-flight transcription and aborts the engine', async () => {
    const engine = createFakeEngine({ manual: true })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => engine.pending.length === 1)
    started.session.cancel()
    expect(engine.cancelCalls).toBeGreaterThanOrEqual(1)
    expect(started.phases[started.phases.length - 1]).toBe('cancelled')
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(started.errors).toHaveLength(0)
  })

  it('reports model-not-ready and succeeds on retry after the model arrives', async () => {
    const bridge = createFakeBridge(makeVoiceModelStatus({ phase: 'not-downloaded' }))
    const harness = createVoiceTestHarness({ bridge })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => started.errors.length === 1)
    expect(started.errors[0]?.code).toBe('model-not-ready')
    expect(started.session.canRetry()).toBe(true)
    expect(harness.engine.requests).toHaveLength(0)
    bridge.emit(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
    expect(started.session.retry()).toBe(true)
    await waitForCondition(() => started.results.length === 1)
    expect(harness.engine.requests).toHaveLength(1)
    expect(harness.controller.getActiveOwner()).toBeNull()
  })

  it('cancels an active recording and disposes the engine when the app is hidden', async () => {
    const engine = createFakeEngine({ manual: true })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => engine.pending.length === 1)
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    spy.mockRestore()
    expect(started.phases).toContain('cancelled')
    expect(engine.disposeCalls).toBeGreaterThanOrEqual(1)
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
  })

  it('prevents overlapping sessions across composer and settings', async () => {
    const harness = createVoiceTestHarness()
    await harness.ready
    const started = await startSession(harness, { owner: 'settings-model' })
    expect(() => harness.controller.startMeter('settings-device', { deviceId: '' })).toThrowError(VoiceError)
    try {
      harness.controller.startVoice('composer', { deviceId: '', language: 'auto' })
    } catch (error) {
      expect((error as VoiceError).code).toBe('busy')
    }
    started.session.cancel()
    const second = await startSession(harness, { owner: 'composer' })
    second.session.cancel()
  })

  it('disposes active sessions, engine and bridge subscriptions on dispose', async () => {
    const engine = createFakeEngine({ manual: true })
    const harness = createVoiceTestHarness({ engine })
    await harness.ready
    expect(harness.bridge.listenerCount()).toBe(1)
    const started = await startSession(harness)
    started.session.stop()
    await waitForCondition(() => engine.pending.length === 1)
    harness.controller.dispose()
    expect(harness.controller.getActiveOwner()).toBeNull()
    expect(engine.disposeCalls).toBeGreaterThanOrEqual(1)
    expect(harness.bridge.listenerCount()).toBe(0)
    expect(harness.media.allTracks.every((track) => track.stopped)).toBe(true)
  })
})
