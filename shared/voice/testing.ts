/**
 * Test doubles for the local voice pipeline. Not imported by application code.
 */
import type {
  AudioContextLike,
  AnalyserNodeLike,
  AudioNodeLike,
  MediaRecorderLike,
  VoiceAudioRuntime,
} from './audio'
import { VoiceController, type VoiceControllerOptions } from './controller'
import type { MediaDeviceInfoLike, MediaDevicesLike } from './devices'
import {
  VoiceError,
  type VoiceBridge,
  type VoiceEngine,
  type VoiceEngineRequest,
  type VoiceEngineResult,
  type VoiceModelStatus,
} from './types'

export function makeVoiceModelStatus(overrides: Partial<VoiceModelStatus> = {}): VoiceModelStatus {
  return {
    phase: 'not-downloaded',
    modelId: 'whisper-base',
    version: '1',
    label: 'Whisper Base',
    totalBytes: 4096,
    dtypes: { wasm: 'q8', webgpu: 'fp16' },
    ...overrides,
  }
}

export interface FakeVoiceBridge extends VoiceBridge {
  state: VoiceModelStatus | null
  downloadCalls: number
  cancelCalls: number
  removeCalls: number
  downloadImpl: (() => Promise<VoiceModelStatus | null>) | null
  statusImpl: (() => Promise<VoiceModelStatus | null>) | null
  cancelImpl: (() => Promise<VoiceModelStatus | null>) | null
  removeImpl: (() => Promise<VoiceModelStatus | null>) | null
  emit: (state: VoiceModelStatus | null) => void
  listenerCount: () => number
}

export function createFakeBridge(initial: VoiceModelStatus | null = makeVoiceModelStatus()): FakeVoiceBridge {
  const listeners = new Set<(state: VoiceModelStatus) => void>()
  const bridge: FakeVoiceBridge = {
    state: initial,
    downloadCalls: 0,
    cancelCalls: 0,
    removeCalls: 0,
    downloadImpl: null,
    statusImpl: null,
    cancelImpl: null,
    removeImpl: null,
    emit(state) {
      bridge.state = state
      if (state !== null) {
        for (const listener of [...listeners]) listener(state)
      }
    },
    listenerCount: () => listeners.size,
    status: async () => (bridge.statusImpl !== null ? bridge.statusImpl() : bridge.state),
    download: async () => {
      bridge.downloadCalls += 1
      return bridge.downloadImpl !== null ? bridge.downloadImpl() : bridge.state
    },
    cancelDownload: async () => {
      bridge.cancelCalls += 1
      return bridge.cancelImpl !== null ? bridge.cancelImpl() : bridge.state
    },
    remove: async () => {
      bridge.removeCalls += 1
      return bridge.removeImpl !== null ? bridge.removeImpl() : bridge.state
    },
    onState(callback) {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },
  }
  return bridge
}

export interface FakeTrack {
  stopped: boolean
  stop: () => void
}

export interface FakeStream {
  stream: MediaStream
  tracks: FakeTrack[]
}

export interface FakeMediaDevices extends MediaDevicesLike {
  devices: MediaDeviceInfoLike[]
  streams: FakeStream[]
  allTracks: FakeTrack[]
  requests: MediaStreamConstraints[]
  getUserMediaImpl: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null
  deviceChangeListeners: Set<() => void>
  setDevices: (devices: MediaDeviceInfoLike[]) => void
  emitDeviceChange: () => void
}

export function createFakeMediaDevices(
  devices: MediaDeviceInfoLike[] = [
    { kind: 'audioinput', deviceId: 'mic-1', label: 'Built-in Microphone' },
    { kind: 'audioinput', deviceId: 'mic-2', label: 'USB Microphone' },
  ],
): FakeMediaDevices {
  const media: FakeMediaDevices = {
    devices: [...devices],
    streams: [],
    allTracks: [],
    requests: [],
    getUserMediaImpl: null,
    deviceChangeListeners: new Set(),
    setDevices(next) {
      media.devices = next
    },
    emitDeviceChange() {
      for (const listener of [...media.deviceChangeListeners]) listener()
    },
    async enumerateDevices() {
      return media.devices.map((device) => ({ ...device }))
    },
    async getUserMedia(constraints) {
      media.requests.push(constraints)
      if (media.getUserMediaImpl !== null) return await media.getUserMediaImpl(constraints)
      const tracks: FakeTrack[] = [{
        stopped: false,
        stop() { this.stopped = true },
      }]
      media.allTracks.push(...tracks)
      const stream = { getTracks: () => tracks } as unknown as MediaStream
      media.streams.push({ stream, tracks })
      return stream
    },
    addEventListener(type, listener) {
      if (type === 'devicechange') media.deviceChangeListeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'devicechange') media.deviceChangeListeners.delete(listener)
    },
  }
  return media
}

export interface FakeAudioRecorder extends MediaRecorderLike {
  chunks: Blob[]
  startCalls: number
  stopCalls: number
}

export interface FakeAudioRuntime extends VoiceAudioRuntime {
  contexts: number
  closedContexts: number
  recorders: FakeAudioRecorder[]
  decodedPcm: Float32Array
  decodeError: unknown
  levelByte: number
  levelSamples: Uint8Array | null
}

export function makeSpeechPcm(seconds = 1, amplitude = 0.1, sampleRate = 16000): Float32Array {
  const length = Math.max(1, Math.round(seconds * sampleRate))
  const pcm = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    pcm[i] = Math.sin((i / sampleRate) * 2 * Math.PI * 220) * amplitude
  }
  return pcm
}

export function makeSilencePcm(seconds = 1, sampleRate = 16000): Float32Array {
  return new Float32Array(Math.max(1, Math.round(seconds * sampleRate)))
}

export function createFakeAudioRuntime(): FakeAudioRuntime {
  let contextsCreated = 0
  let contextsClosed = 0
  const audio: FakeAudioRuntime = {
    contexts: 0,
    closedContexts: 0,
    recorders: [],
    decodedPcm: makeSpeechPcm(1),
    decodeError: null,
    levelByte: 128,
    levelSamples: null,
    async getUserMedia() {
      throw new VoiceError('unsupported', 'Audio runtime delegates to media devices.')
    },
    createAudioContext() {
      contextsCreated += 1
      audio.contexts = contextsCreated
      const analyser: AnalyserNodeLike = {
        fftSize: 16,
        smoothingTimeConstant: 0.6,
        getByteTimeDomainData(array: Uint8Array) {
          if (audio.levelSamples !== null) {
            const source = audio.levelSamples
            for (let i = 0; i < array.length; i += 1) {
              array[i] = source[i % source.length] ?? 128
            }
            return
          }
          array.fill(audio.levelByte)
        },
        connect() {},
        disconnect() {},
      }
      const source: AudioNodeLike = { connect() {}, disconnect() {} }
      const context: AudioContextLike = {
        sampleRate: 16000,
        state: 'running',
        createMediaStreamSource: () => source,
        createAnalyser: () => analyser,
        decodeAudioData: async () => {
          if (audio.decodeError !== null) throw audio.decodeError
          const pcm = audio.decodedPcm
          return {
            numberOfChannels: 1,
            length: pcm.length,
            sampleRate: 16000,
            getChannelData: () => pcm,
          }
        },
        resume: async () => undefined,
        close: async () => {
          contextsClosed += 1
          audio.closedContexts = contextsClosed
        },
      }
      return context
    },
    createMediaRecorder(stream) {
      const recorder: FakeAudioRecorder = {
        state: 'inactive',
        mimeType: 'audio/webm',
        chunks: [],
        startCalls: 0,
        stopCalls: 0,
        ondataavailable: null,
        onstop: null,
        onerror: null,
        start() {
          recorder.startCalls += 1
          recorder.state = 'recording'
        },
        stop() {
          recorder.stopCalls += 1
          if (recorder.state === 'inactive') return
          recorder.state = 'inactive'
          const chunk = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' })
          recorder.chunks.push(chunk)
          recorder.ondataavailable?.({ data: chunk })
          recorder.onstop?.()
        },
      }
      void stream
      audio.recorders.push(recorder)
      return recorder
    },
    decodeAudioData: async (_context, _data) => {
      if (audio.decodeError !== null) throw audio.decodeError
      const pcm = audio.decodedPcm
      return {
        numberOfChannels: 1,
        length: pcm.length,
        sampleRate: 16000,
        getChannelData: () => pcm,
      }
    },
  }
  return audio
}

export interface FakeVoiceEngine extends VoiceEngine {
  requests: VoiceEngineRequest[]
  resultText: string
  inferenceMs: number
  device: 'webgpu' | 'wasm'
  fallbackReason: string | null
  failNext: VoiceError | null
  manual: boolean
  pending: Array<{
    request: VoiceEngineRequest
    resolve: (result: VoiceEngineResult) => void
    reject: (error: unknown) => void
  }>
  cancelCalls: number
  disposeCalls: number
  resolveNext: (overrides?: Partial<VoiceEngineResult>) => boolean
  rejectNext: (error: unknown) => boolean
}

export function createFakeEngine(options: {
  resultText?: string
  inferenceMs?: number
  device?: 'webgpu' | 'wasm'
  fallbackReason?: string | null
  failNext?: VoiceError | null
  manual?: boolean
} = {}): FakeVoiceEngine {
  const engine: FakeVoiceEngine = {
    requests: [],
    resultText: options.resultText ?? 'hello from voice',
    inferenceMs: options.inferenceMs ?? 400,
    device: options.device ?? 'wasm',
    fallbackReason: options.fallbackReason ?? null,
    failNext: options.failNext ?? null,
    manual: options.manual ?? false,
    pending: [],
    cancelCalls: 0,
    disposeCalls: 0,
    resolveNext(overrides = {}) {
      const entry = engine.pending.shift()
      if (entry === undefined) return false
      const audioSeconds = entry.request.pcm.length / 16000
      entry.resolve({
        text: engine.resultText,
        device: engine.device,
        fallbackReason: engine.fallbackReason,
        loadMs: 100,
        inferenceMs: engine.inferenceMs,
        audioSeconds,
        language: entry.request.language === 'auto' ? 'en' : entry.request.language,
        detectedLanguage: entry.request.language === 'auto' ? 'en' : null,
        ...overrides,
      })
      return true
    },
    rejectNext(error) {
      const entry = engine.pending.shift()
      if (entry === undefined) return false
      entry.reject(error)
      return true
    },
    transcribe(request) {
      engine.requests.push(request)
      request.onStatus?.('loading')
      request.onProgress?.({ percent: 50, loaded: 50, total: 100, file: 'model.onnx' })
      request.onStatus?.('transcribing')
      if (engine.failNext !== null) {
        const error = engine.failNext
        engine.failNext = null
        return Promise.reject(error)
      }
      const audioSeconds = request.pcm.length / 16000
      const result: VoiceEngineResult = {
        text: engine.resultText,
        device: engine.device,
        fallbackReason: engine.fallbackReason,
        loadMs: 100,
        inferenceMs: engine.inferenceMs,
        audioSeconds,
        language: request.language === 'auto' ? 'en' : request.language,
        detectedLanguage: request.language === 'auto' ? 'en' : null,
      }
      if (!engine.manual) return Promise.resolve(result)
      return new Promise<VoiceEngineResult>((resolve, reject) => {
        engine.pending.push({ request, resolve, reject })
      })
    },
    cancel() {
      engine.cancelCalls += 1
      for (const entry of engine.pending.splice(0)) {
        entry.reject(new VoiceError('cancelled', 'Voice input was cancelled.'))
      }
    },
    dispose() {
      engine.disposeCalls += 1
      for (const entry of engine.pending.splice(0)) {
        entry.reject(new VoiceError('cancelled', 'Voice input was cancelled.'))
      }
    },
  }
  return engine
}

export interface VoiceTestHarnessOptions {
  bridge?: FakeVoiceBridge
  media?: FakeMediaDevices
  audio?: FakeAudioRuntime
  engine?: FakeVoiceEngine
  deviceTestDurationMs?: number
  recordingMaxDurationMs?: number
  modelTestMaxDurationMs?: number
  openSettings?: () => void
  now?: () => number
  modelBase?: () => string
  ortUrls?: () => { mjs: string; wasm: string }
}

export interface VoiceTestHarness {
  controller: VoiceController
  bridge: FakeVoiceBridge
  media: FakeMediaDevices
  audio: FakeAudioRuntime
  engine: FakeVoiceEngine
  ready: Promise<void>
}

export function createVoiceTestHarness(options: VoiceTestHarnessOptions = {}): VoiceTestHarness {
  const bridge = options.bridge ?? createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 }))
  const media = options.media ?? createFakeMediaDevices()
  const audio = options.audio ?? createFakeAudioRuntime()
  const engine = options.engine ?? createFakeEngine()
  const controllerOptions: VoiceControllerOptions = {
    bridge,
    createEngine: () => engine,
    mediaDevices: () => media,
    audioRuntime: () => audio,
    openSettings: options.openSettings ?? (() => undefined),
    deviceTestDurationMs: options.deviceTestDurationMs ?? 40,
    recordingMaxDurationMs: options.recordingMaxDurationMs ?? 60_000,
    modelTestMaxDurationMs: options.modelTestMaxDurationMs ?? 60_000,
    now: options.now,
    modelBase: options.modelBase,
    ortUrls: options.ortUrls,
  }
  const controller = new VoiceController(controllerOptions)
  const ready = controller.refreshModelStatus().then(() => undefined)
  return { controller, bridge, media, audio, engine, ready }
}

export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2000,
  intervalMs = 5,
): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
