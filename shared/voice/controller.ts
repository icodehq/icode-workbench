import {
  VoiceMeterCapture,
  VoiceRecorderCapture,
  createBrowserAudioRuntime,
  type VoiceAudioRuntime,
} from './audio'
import {
  listAudioInputDevices,
  type MediaDevicesLike,
} from './devices'
import {
  VoiceError,
  type DeviceTestResult,
  type VoiceBridge,
  type VoiceEngine,
  type VoiceEnginePhase,
  type VoiceLanguage,
  type VoiceMeterSession,
  type VoiceModelDtypes,
  type VoiceModelStatus,
  type VoiceOwner,
  type VoiceProgress,
  type VoiceResult,
  type VoiceSession,
  type VoiceSessionCallbacks,
  type VoiceSessionStartOptions,
} from './types'
import { voiceAssetUrls } from './urls'

export const DEFAULT_DEVICE_TEST_MS = 4500
export const DEFAULT_RECORDING_MAX_MS = 120_000
export const DEFAULT_MODEL_TEST_MAX_MS = 15_000

export interface VoiceControllerOptions {
  bridge: VoiceBridge
  createEngine: () => VoiceEngine
  mediaDevices?: () => MediaDevicesLike | null | undefined
  audioRuntime?: () => VoiceAudioRuntime
  modelBase?: () => string
  ortUrls?: () => { mjs: string; wasm: string }
  openSettings?: () => void
  deviceTestDurationMs?: number
  recordingMaxDurationMs?: number
  modelTestMaxDurationMs?: number
  now?: () => number
}

interface MeterState {
  owner: VoiceOwner
  token: symbol
  cancelled: boolean
  finished: boolean
  capture: VoiceMeterCapture | null
  resolve: (result: DeviceTestResult) => void
  reject: (error: VoiceError) => void
  cancel: (notifyReject: boolean) => void
}

interface SessionState {
  owner: VoiceOwner
  token: symbol | null
  language: VoiceLanguage
  maxDurationMs: number
  callbacks: VoiceSessionCallbacks
  phase: 'requesting' | 'recording' | 'stopping' | 'transcribing' | 'done' | 'error' | 'cancelled'
  capture: VoiceRecorderCapture | null
  cancelled: boolean
  retry: { pcm: Float32Array; audioSeconds: number } | null
  session: VoiceSession
}

function toVoiceError(error: unknown, fallbackCode: VoiceError['code']): VoiceError {
  if (error instanceof VoiceError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new VoiceError(fallbackCode, message || 'Voice input failed.', { cause: error })
}

function defer<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Owns the shared local voice pipeline: device access, silence gating, the
 * Whisper engine lifecycle, model status and the single-session mutex used by
 * Settings tests and every chat composer. Audio and transcripts stay in
 * memory; nothing here writes to disk or the network.
 */
export class VoiceController {
  private readonly bridge: VoiceBridge
  private readonly createEngine: () => VoiceEngine
  private readonly mediaDevicesProvider: () => MediaDevicesLike | null | undefined
  private readonly audioRuntimeProvider: () => VoiceAudioRuntime
  private readonly modelBaseProvider: () => string
  private readonly ortUrlsProvider: () => { mjs: string; wasm: string }
  private readonly openSettingsHandler: () => void
  private readonly deviceTestDurationMs: number
  private readonly recordingMaxDurationMs: number
  private readonly modelTestMaxDurationMs: number
  readonly now: () => number

  private claim: { token: symbol; owner: VoiceOwner } | null = null
  private meterState: MeterState | null = null
  private sessionState: SessionState | null = null
  private engine: VoiceEngine | null = null
  private modelStatus: VoiceModelStatus | null = null
  private statusRevision = 0
  private connected = false
  private disposed = false
  private unsubscribeBridge: (() => void) | null = null
  private readonly activeListeners = new Set<() => void>()
  private readonly modelListeners = new Set<() => void>()
  private readonly visibilityHandler = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.cancelActive()
      this.disposeEngine()
    }
  }

  constructor(options: VoiceControllerOptions) {
    this.bridge = options.bridge
    this.createEngine = options.createEngine
    this.mediaDevicesProvider = options.mediaDevices
      ?? (() => (typeof navigator !== 'undefined'
        ? (navigator.mediaDevices as unknown as MediaDevicesLike | undefined) ?? null
        : null))
    this.audioRuntimeProvider = options.audioRuntime
      ?? (() => createBrowserAudioRuntime(this.mediaDevicesProvider()))
    this.modelBaseProvider = options.modelBase ?? (() => voiceAssetUrls().modelBase)
    this.ortUrlsProvider = options.ortUrls ?? (() => voiceAssetUrls().ort)
    this.openSettingsHandler = options.openSettings ?? (() => {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('icode:open-voice-settings'))
    })
    this.deviceTestDurationMs = options.deviceTestDurationMs ?? DEFAULT_DEVICE_TEST_MS
    this.recordingMaxDurationMs = options.recordingMaxDurationMs ?? DEFAULT_RECORDING_MAX_MS
    this.modelTestMaxDurationMs = options.modelTestMaxDurationMs ?? DEFAULT_MODEL_TEST_MAX_MS
    this.now = options.now ?? (() => Date.now())
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.visibilityHandler)
    }
    void this.connect()
  }

  // ------------------------------------------------------------- model state

  connect(): Promise<VoiceModelStatus | null> {
    if (this.connected) return Promise.resolve(this.modelStatus)
    this.connected = true
    try {
      this.unsubscribeBridge = this.bridge.onState((state) => {
        this.statusRevision += 1
        this.applyModelStatus(state)
      })
    } catch {
      this.unsubscribeBridge = null
    }
    return this.refreshModelStatus()
  }

  async refreshModelStatus(): Promise<VoiceModelStatus | null> {
    if (this.disposed) return null
    const revision = this.statusRevision
    try {
      const state = await this.bridge.status()
      if (this.disposed) return null
      if (revision === this.statusRevision) this.applyModelStatus(state)
      return this.modelStatus
    } catch {
      return this.modelStatus
    }
  }

  private applyModelStatus(state: VoiceModelStatus | null): void {
    this.modelStatus = state
    if (state === null || state.phase !== 'ready') {
      // Removing or updating the model invalidates loaded ONNX sessions.
      this.disposeEngine()
    }
    for (const listener of [...this.modelListeners]) listener()
  }

  getModelStatus = (): VoiceModelStatus | null => this.modelStatus

  subscribeModel = (listener: () => void): (() => void) => {
    this.modelListeners.add(listener)
    return () => { this.modelListeners.delete(listener) }
  }

  async downloadModel(): Promise<VoiceModelStatus | null> {
    try {
      const state = await this.bridge.download()
      if (state !== null) {
        this.statusRevision += 1
        this.applyModelStatus(state)
      }
      return state ?? this.modelStatus
    } catch (error) {
      throw new VoiceError('download-failed', error instanceof Error ? error.message : String(error), { cause: error })
    }
  }

  async cancelDownload(): Promise<VoiceModelStatus | null> {
    try {
      const state = await this.bridge.cancelDownload()
      if (state !== null) {
        this.statusRevision += 1
        this.applyModelStatus(state)
      }
      return state ?? this.modelStatus
    } catch {
      return this.modelStatus
    }
  }

  async removeModel(): Promise<VoiceModelStatus | null> {
    this.disposeEngine()
    try {
      const state = await this.bridge.remove()
      if (state !== null) {
        this.statusRevision += 1
        this.applyModelStatus(state)
      }
      return state ?? this.modelStatus
    } catch {
      return this.modelStatus
    }
  }

  // ----------------------------------------------------------- active store

  getActiveOwner = (): VoiceOwner | null => this.claim?.owner ?? null

  subscribeActive = (listener: () => void): (() => void) => {
    this.activeListeners.add(listener)
    return () => { this.activeListeners.delete(listener) }
  }

  private notifyActive(): void {
    for (const listener of [...this.activeListeners]) listener()
  }

  private claimOwner(owner: VoiceOwner): symbol {
    if (this.disposed) throw new VoiceError('unsupported', 'Voice input is unavailable.')
    if (this.claim !== null) {
      throw new VoiceError('busy', 'Another voice session is already running.')
    }
    const token = Symbol(owner)
    this.claim = { token, owner }
    this.notifyActive()
    return token
  }

  private releaseOwner(token: symbol | null): void {
    if (token === null) return
    if (this.claim?.token === token) {
      this.claim = null
      this.notifyActive()
    }
  }

  // ---------------------------------------------------------------- helpers

  get available(): boolean {
    return this.mediaDevicesProvider() !== null
  }

  getMediaDevices(): MediaDevicesLike | null {
    return this.mediaDevicesProvider() ?? null
  }

  async listDevices() {
    return await listAudioInputDevices(this.getMediaDevices())
  }

  openSettings(): void {
    this.openSettingsHandler()
  }

  private ensureModelReady(): Promise<VoiceModelStatus> {
    return this.refreshModelStatus().then((state) => {
      if (state === null || state.phase !== 'ready') {
        throw new VoiceError('model-not-ready', 'The voice model is not downloaded.')
      }
      return state
    })
  }

  private getEngine(): VoiceEngine {
    if (this.engine === null) {
      try {
        this.engine = this.createEngine()
      } catch (error) {
        throw new VoiceError('model-load-failed', 'The voice engine could not start.', { cause: error })
      }
    }
    return this.engine
  }

  disposeEngine(): void {
    const engine = this.engine
    this.engine = null
    if (engine !== null) {
      try {
        engine.dispose()
      } catch {
        // Best effort.
      }
    }
  }

  private dtypesFor(state: VoiceModelStatus): VoiceModelDtypes {
    return state.dtypes ?? { wasm: 'q8' }
  }

  private async transcribePcm(
    state: SessionState,
    pcm: Float32Array,
  ): Promise<VoiceResult> {
    const model = await this.ensureModelReady()
    if (state.cancelled) throw new VoiceError('cancelled', 'Voice input was cancelled.')
    const engine = this.getEngine()
    if (state.cancelled) throw new VoiceError('cancelled', 'Voice input was cancelled.')
    const onProgress = (progress: VoiceProgress): void => {
      if (!state.cancelled) state.callbacks.onProgress?.(progress)
    }
    const onStatus = (phase: VoiceEnginePhase): void => {
      if (!state.cancelled) state.callbacks.onEnginePhase?.(phase)
    }
    let result
    try {
      result = await engine.transcribe({
        pcm,
        language: state.language,
        modelId: model.modelId,
        modelBase: this.modelBaseProvider(),
        dtypes: this.dtypesFor(model),
        ort: this.ortUrlsProvider(),
        onProgress,
        onStatus,
      })
    } catch (error) {
      if (state.cancelled) throw new VoiceError('cancelled', 'Voice input was cancelled.')
      if (error instanceof VoiceError && error.code === 'cancelled') {
        throw new VoiceError('transcribe-failed', 'The transcription was interrupted.', { cause: error })
      }
      throw toVoiceError(error, 'transcribe-failed')
    }
    if (state.cancelled) throw new VoiceError('cancelled', 'Voice input was cancelled.')
    return { ...result, durationMs: result.inferenceMs }
  }

  // --------------------------------------------------------------- device test

  startMeter(
    owner: VoiceOwner,
    options: { deviceId: string; durationMs?: number; onLevel?: (level: number) => void },
  ): VoiceMeterSession {
    const token = this.claimOwner(owner)
    const deferred = defer<DeviceTestResult>()
    // Callers that stop/cancel early may ignore the promise.
    deferred.promise.catch(() => undefined)
    const state: MeterState = {
      owner,
      token,
      cancelled: false,
      finished: false,
      capture: null,
      resolve: deferred.resolve,
      reject: deferred.reject,
      cancel: () => undefined,
    }
    this.meterState = state
    const durationMs = options.durationMs ?? this.deviceTestDurationMs
    const finish = (): void => {
      if (state.finished) return
      state.finished = true
      const capture = state.capture
      state.capture = null
      if (this.meterState === state) this.meterState = null
      const result = capture?.stop() ?? { hadSound: false, peak: 0, fellBack: false }
      this.releaseOwner(state.token)
      state.resolve(result)
    }
    const cancel = (notifyReject: boolean): void => {
      if (state.finished) return
      state.finished = true
      state.cancelled = true
      const capture = state.capture
      state.capture = null
      if (this.meterState === state) this.meterState = null
      capture?.cancel()
      this.releaseOwner(state.token)
      if (notifyReject) state.reject(new VoiceError('cancelled', 'The microphone test was cancelled.'))
    }
    state.cancel = cancel
    const session: VoiceMeterSession = {
      owner,
      stop: finish,
      cancel: () => cancel(true),
      result: deferred.promise,
    }
    void (async () => {
      try {
        const capture = await VoiceMeterCapture.start({
          mediaDevices: this.getMediaDevices(),
          deviceId: options.deviceId,
          runtime: this.audioRuntimeProvider(),
          onLevel: options.onLevel,
          maxDurationMs: durationMs,
          onAutoStop: finish,
        })
        if (state.finished) {
          capture.cancel()
          return
        }
        state.capture = capture
      } catch (error) {
        if (state.finished) return
        state.finished = true
        if (this.meterState === state) this.meterState = null
        this.releaseOwner(state.token)
        state.reject(toVoiceError(error, 'unknown'))
      }
    })()
    return session
  }

  // --------------------------------------------------------------- voice input

  startVoice(owner: VoiceOwner, options: VoiceSessionStartOptions): VoiceSession {
    const token = this.claimOwner(owner)
    const callbacks = options.callbacks ?? {}
    const maxDurationMs = options.maxDurationMs
      ?? (owner === 'settings-model' ? this.modelTestMaxDurationMs : this.recordingMaxDurationMs)
    const state: SessionState = {
      owner,
      token,
      language: options.language,
      maxDurationMs,
      callbacks,
      phase: 'requesting',
      capture: null,
      cancelled: false,
      retry: null,
      session: null as unknown as VoiceSession,
    }

    const finishWithError = (error: VoiceError, keepRetry: boolean): void => {
      if (state.cancelled) return
      state.phase = 'error'
      if (!keepRetry) state.retry = null
      const held = state.token
      state.token = null
      if (this.sessionState === state) this.sessionState = null
      this.releaseOwner(held)
      state.callbacks.onError?.(error)
      state.callbacks.onPhase?.('error')
    }

    const runTranscribe = (pcm: Float32Array, _audioSeconds: number): void => {
      state.phase = 'transcribing'
      state.callbacks.onPhase?.('transcribing')
      void this.transcribePcm(state, pcm).then((result) => {
        if (state.cancelled) return
        state.phase = 'done'
        state.retry = null
        const held = state.token
        state.token = null
        if (this.sessionState === state) this.sessionState = null
        this.releaseOwner(held)
        state.callbacks.onPhase?.('done')
        state.callbacks.onResult?.(result)
      }, (error: unknown) => {
        if (state.cancelled) return
        finishWithError(toVoiceError(error, 'transcribe-failed'), true)
      })
    }

    const stop = (): void => {
      if (state.phase === 'requesting') {
        session.cancel()
        return
      }
      if (state.phase !== 'recording') return
      state.phase = 'stopping'
      const capture = state.capture
      if (capture === null) return
      void capture.stop().then((recording) => {
        if (state.capture === capture) state.capture = null
        if (state.cancelled) return
        if (!recording.hasSpeech) {
          finishWithError(new VoiceError('no-speech', 'No speech was detected.'), false)
          return
        }
        state.retry = { pcm: recording.pcm, audioSeconds: recording.audioSeconds }
        runTranscribe(recording.pcm.slice(), recording.audioSeconds)
      }, (error: unknown) => {
        if (state.capture === capture) state.capture = null
        if (state.cancelled) return
        const voiceError = toVoiceError(error, 'transcribe-failed')
        finishWithError(voiceError.code === 'cancelled'
          ? new VoiceError('transcribe-failed', 'The recording was interrupted.', { cause: error })
          : voiceError, false)
      })
    }

    const cancel = (): void => {
      if (state.cancelled) return
      const wasActive = state.phase !== 'done' && state.phase !== 'error' && state.phase !== 'cancelled'
      const wasTranscribing = state.phase === 'transcribing'
      state.cancelled = true
      state.phase = 'cancelled'
      const capture = state.capture
      state.capture = null
      capture?.cancel()
      if (wasTranscribing && this.engine !== null) {
        try {
          this.engine.cancel()
        } catch {
          // Best effort.
        }
      }
      state.retry = null
      const held = state.token
      state.token = null
      if (this.sessionState === state) this.sessionState = null
      this.releaseOwner(held)
      if (wasActive) state.callbacks.onPhase?.('cancelled')
    }

    const retry = (): boolean => {
      if (state.cancelled || state.phase !== 'error' || state.retry === null) return false
      let nextToken: symbol
      try {
        nextToken = this.claimOwner(owner)
      } catch (error) {
        state.callbacks.onError?.(toVoiceError(error, 'busy'))
        return false
      }
      const retryData = state.retry
      state.token = nextToken
      state.cancelled = false
      state.phase = 'transcribing'
      this.sessionState = state
      runTranscribe(retryData.pcm.slice(), retryData.audioSeconds)
      return true
    }

    const session: VoiceSession = {
      owner,
      stop,
      cancel,
      retry,
      canRetry: () => state.phase === 'error' && state.retry !== null,
      dispose: () => {
        state.retry = null
        if (state.phase === 'requesting' || state.phase === 'recording' || state.phase === 'stopping' || state.phase === 'transcribing') {
          cancel()
        }
      },
    }
    state.session = session
    this.sessionState = state

    callbacks.onPhase?.('requesting')
    void (async () => {
      try {
        const capture = await VoiceRecorderCapture.start({
          mediaDevices: this.getMediaDevices(),
          deviceId: options.deviceId,
          runtime: this.audioRuntimeProvider(),
          onLevel: callbacks.onLevel,
          maxDurationMs,
          onAutoStop: stop,
        })
        if (state.cancelled) {
          capture.cancel()
          return
        }
        state.capture = capture
        state.phase = 'recording'
        callbacks.onPhase?.('recording')
        if (capture.fellBack) callbacks.onFallback?.()
      } catch (error) {
        if (state.cancelled) return
        finishWithError(toVoiceError(error, 'unknown'), false)
      }
    })()
    return session
  }

  cancelActive(): void {
    const session = this.sessionState
    if (session !== null) {
      session.session.cancel()
      return
    }
    const meter = this.meterState
    if (meter !== null) meter.cancel(true)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelActive()
    this.disposeEngine()
    if (this.unsubscribeBridge !== null) {
      try {
        this.unsubscribeBridge()
      } catch {
        // Best effort.
      }
      this.unsubscribeBridge = null
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.visibilityHandler)
    }
    this.activeListeners.clear()
    this.modelListeners.clear()
  }
}

/** Error code display key for Settings/composer notices. */
export function voiceErrorMessageKey(code: VoiceError['code']): string {
  switch (code) {
    case 'permission-denied':
      return 'Microphone access was denied. Allow microphone access in system settings and try again.'
    case 'no-device':
      return 'No microphone was found. Connect one and try again.'
    case 'device-busy':
      return 'The microphone is in use by another application. Close it and try again.'
    case 'no-speech':
      return 'No speech was detected.'
    case 'model-not-ready':
      return 'Download the voice model first.'
    case 'model-load-failed':
      return 'The voice model could not be loaded.'
    case 'transcribe-failed':
      return 'Speech recognition failed.'
    case 'timeout':
      return 'Speech recognition timed out. Try again.'
    case 'cancelled':
      return 'Voice input was cancelled.'
    case 'busy':
      return 'Another voice session is already running.'
    case 'unsupported':
      return 'Voice input is unavailable.'
    case 'insert-failed':
      return 'The transcript could not be inserted.'
    case 'download-failed':
      return 'Voice model download failed.'
    default:
      return 'Voice input failed.'
  }
}
