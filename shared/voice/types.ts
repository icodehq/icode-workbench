/**
 * Shared contracts for local voice input. Renderer UI, the Whisper worker and
 * the Electron main-process model manager all speak these shapes; audio and
 * transcripts stay in renderer memory and are never sent to a host or API.
 */

export type VoiceLanguage = 'auto' | 'zh' | 'en'

export type VoiceOwner = 'composer' | 'settings-device' | 'settings-model'

export type VoiceModelPhase =
  | 'not-downloaded'
  | 'downloading'
  | 'ready'
  | 'update-required'
  | 'error'

export interface VoiceModelDtypes {
  wasm: string
  webgpu?: string
}

export interface VoiceModelStatus {
  phase: VoiceModelPhase
  modelId: string
  version: string
  label: string
  totalBytes: number
  downloadedBytes?: number
  percent?: number
  bytes?: number
  error?: string
  dtypes?: VoiceModelDtypes
}

/** The restricted bridge exposed by Electron preload (`window.icodeShell.voice`). */
export interface VoiceBridge {
  status: () => Promise<VoiceModelStatus | null>
  download: () => Promise<VoiceModelStatus | null>
  cancelDownload: () => Promise<VoiceModelStatus | null>
  remove: () => Promise<VoiceModelStatus | null>
  onState: (callback: (state: VoiceModelStatus) => void) => () => void
}

export interface VoicePreferences {
  enabled: boolean
  deviceId: string
  deviceLabel: string
  language: VoiceLanguage
}

export interface VoiceDevice {
  deviceId: string
  label: string
  index: number
}

export type VoiceErrorCode =
  | 'permission-denied'
  | 'no-device'
  | 'device-busy'
  | 'no-speech'
  | 'model-not-ready'
  | 'model-load-failed'
  | 'transcribe-failed'
  | 'timeout'
  | 'cancelled'
  | 'busy'
  | 'unsupported'
  | 'insert-failed'
  | 'download-failed'
  | 'unknown'

export class VoiceError extends Error {
  readonly code: VoiceErrorCode

  constructor(code: VoiceErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'VoiceError'
    this.code = code
  }
}

export interface VoiceProgress {
  loaded?: number
  total?: number
  percent?: number
  file?: string
}

export type VoiceEnginePhase = 'loading' | 'detecting' | 'transcribing'

export type VoiceEngineDevice = 'webgpu' | 'wasm'

export interface VoiceEngineRequest {
  pcm: Float32Array
  language: VoiceLanguage
  modelId: string
  /** Same-origin base URL serving `/voice-models/<modelId>/...` without the id. */
  modelBase: string
  dtypes: VoiceModelDtypes
  ort: { mjs: string; wasm: string }
  onProgress?: (progress: VoiceProgress) => void
  onStatus?: (phase: VoiceEnginePhase) => void
}

export interface VoiceEngineResult {
  text: string
  device: VoiceEngineDevice
  fallbackReason: string | null
  loadMs: number
  inferenceMs: number
  audioSeconds: number
  language: string
  detectedLanguage: string | null
}

export interface VoiceEngine {
  transcribe: (request: VoiceEngineRequest) => Promise<VoiceEngineResult>
  cancel: () => void
  dispose: () => void
}

export interface VoiceResult extends VoiceEngineResult {
  /** Recognition time in milliseconds (excludes one-time model load). */
  durationMs: number
}

export interface DeviceTestResult {
  hadSound: boolean
  peak: number
  fellBack: boolean
}

export interface RecordingResult {
  pcm: Float32Array
  durationMs: number
  audioSeconds: number
  hasSpeech: boolean
  fellBack: boolean
  rms: number
  peak: number
}

export interface VoiceSessionCallbacks {
  onPhase?: (phase: 'requesting' | 'recording' | 'transcribing' | 'done' | 'error' | 'cancelled') => void
  onLevel?: (level: number) => void
  onEnginePhase?: (phase: VoiceEnginePhase) => void
  onProgress?: (progress: VoiceProgress) => void
  onResult?: (result: VoiceResult) => void
  onError?: (error: VoiceError) => void
  onFallback?: () => void
}

export interface VoiceSessionStartOptions {
  deviceId: string
  language: VoiceLanguage
  maxDurationMs?: number
  callbacks?: VoiceSessionCallbacks
}

export interface VoiceSession {
  readonly owner: VoiceOwner
  /** Stop recording and transcribe; a second call is a no-op. */
  stop: () => void
  /** Cancel recording or transcription and release every audio resource. */
  cancel: () => void
  /** Re-run transcription with the retained PCM after a model/worker failure. */
  retry: () => boolean
  /** True when `retry()` can reuse the last recording. */
  canRetry: () => boolean
  /** Drop retained audio without callbacks. */
  dispose: () => void
}

export interface VoiceMeterSession {
  readonly owner: VoiceOwner
  stop: () => void
  cancel: () => void
  readonly result: Promise<DeviceTestResult>
}
