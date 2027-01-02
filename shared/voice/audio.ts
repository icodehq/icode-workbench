import {
  openMicrophoneStream,
  stopMediaStream,
  type MediaDevicesLike,
  type MicrophoneStreamResult,
} from './devices'
import { analyzePcm, audioBufferToPcm16k, type AudioBufferLike } from './pcm'
import {
  VoiceError,
  type DeviceTestResult,
  type RecordingResult,
} from './types'

export interface AudioNodeLike {
  connect?: (destination: unknown) => void
  disconnect?: () => void
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize?: number
  smoothingTimeConstant?: number
  frequencyBinCount?: number
  getByteTimeDomainData?: (array: Uint8Array) => void
}

export interface AudioContextLike {
  sampleRate?: number
  state?: string
  createMediaStreamSource?: (stream: MediaStream) => AudioNodeLike
  createAnalyser?: () => AnalyserNodeLike
  decodeAudioData?: (
    data: ArrayBuffer,
    success?: (buffer: AudioBufferLike) => void,
    error?: (error: unknown) => void,
  ) => Promise<AudioBufferLike> | void
  close?: () => Promise<void> | void
  resume?: () => Promise<void> | void
}

export interface MediaRecorderLike {
  state?: string
  mimeType?: string
  ondataavailable: ((event: { data: Blob }) => void) | null
  onstop: ((event?: unknown) => void) | null
  onerror: ((event?: unknown) => void) | null
  start: (timeslice?: number) => void
  stop: () => void
}

export interface VoiceAudioRuntime {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  createAudioContext: () => AudioContextLike
  createMediaRecorder: (stream: MediaStream) => MediaRecorderLike | null
  decodeAudioData: (context: AudioContextLike, data: ArrayBuffer) => Promise<AudioBufferLike>
}

export const LEVEL_POLL_MS = 80
export const DEVICE_TEST_SOUND_THRESHOLD = 0.04
const RECORDER_STOP_FALLBACK_MS = 1500

function preferredMimeType(): string | undefined {
  try {
    if (typeof MediaRecorder === 'undefined') return undefined
    if (typeof MediaRecorder.isTypeSupported !== 'function') return undefined
    for (const mime of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
      if (MediaRecorder.isTypeSupported(mime)) return mime
    }
  } catch {
    // Fall through to the browser default.
  }
  return undefined
}

export function createBrowserAudioRuntime(
  mediaDevices: MediaDevicesLike | null | undefined,
): VoiceAudioRuntime {
  return {
    getUserMedia: async (constraints) => {
      if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
        throw new VoiceError('unsupported', 'Microphone access is unavailable.')
      }
      return await mediaDevices.getUserMedia(constraints)
    },
    createAudioContext: () => {
      const scope = globalThis as unknown as {
        AudioContext?: new () => AudioContextLike
        webkitAudioContext?: new () => AudioContextLike
      }
      const Ctor = scope.AudioContext ?? scope.webkitAudioContext
      if (Ctor === undefined) {
        throw new VoiceError('unsupported', 'Audio capture is unavailable.')
      }
      return new Ctor()
    },
    createMediaRecorder: (stream) => {
      if (typeof MediaRecorder === 'undefined') return null
      const mimeType = preferredMimeType()
      try {
        return (mimeType === undefined
          ? new MediaRecorder(stream)
          : new MediaRecorder(stream, { mimeType })) as unknown as MediaRecorderLike
      } catch {
        try {
          return new MediaRecorder(stream) as unknown as MediaRecorderLike
        } catch {
          return null
        }
      }
    },
    decodeAudioData: (context, data) => {
      const decode = context.decodeAudioData
      if (typeof decode !== 'function') {
        return Promise.reject(new VoiceError('unsupported', 'Audio decoding is unavailable.'))
      }
      return new Promise<AudioBufferLike>((resolve, reject) => {
        let settled = false
        const done = (value: AudioBufferLike): void => {
          if (settled) return
          settled = true
          resolve(value)
        }
        const fail = (error: unknown): void => {
          if (settled) return
          settled = true
          reject(error)
        }
        try {
          // decodeAudioData detaches its input; pass a copy so callers keep the blob.
          const copy = data.slice(0)
          const maybe = decode.call(context, copy, done, fail)
          if (maybe !== undefined && typeof (maybe as Promise<AudioBufferLike>).then === 'function') {
            ;(maybe as Promise<AudioBufferLike>).then(done, fail)
          }
        } catch (error) {
          fail(error)
        }
      })
    },
  }
}

/** Sample a microphone stream's time-domain waveform into a 0..1 display level. */
export class LevelMeter {
  private readonly context: AudioContextLike
  private readonly source: AudioNodeLike | null
  private readonly analyser: AnalyserNodeLike | null
  private readonly samples: Uint8Array
  private disposed = false

  constructor(stream: MediaStream, runtime: VoiceAudioRuntime) {
    this.context = runtime.createAudioContext()
    try {
      if (typeof this.context.resume === 'function' && this.context.state === 'suspended') {
        void Promise.resolve(this.context.resume()).catch(() => undefined)
      }
      if (
        typeof this.context.createMediaStreamSource !== 'function'
        || typeof this.context.createAnalyser !== 'function'
      ) {
        throw new VoiceError('unsupported', 'Audio analysis is unavailable.')
      }
      this.source = this.context.createMediaStreamSource(stream)
      this.analyser = this.context.createAnalyser()
      const size = typeof this.analyser.fftSize === 'number' && this.analyser.fftSize > 0
        ? this.analyser.fftSize
        : 1024
      if (typeof this.analyser.fftSize === 'number') this.analyser.fftSize = size
      if (typeof this.analyser.smoothingTimeConstant === 'number') {
        this.analyser.smoothingTimeConstant = 0.6
      }
      this.source.connect?.(this.analyser)
      this.samples = new Uint8Array(size)
    } catch (error) {
      try {
        void Promise.resolve(this.context.close?.()).catch(() => undefined)
      } catch {
        // Best effort.
      }
      throw error
    }
  }

  get audioContext(): AudioContextLike {
    return this.context
  }

  read(): number {
    if (this.disposed || this.analyser === null || typeof this.analyser.getByteTimeDomainData !== 'function') {
      return 0
    }
    try {
      this.analyser.getByteTimeDomainData(this.samples)
    } catch {
      return 0
    }
    let sum = 0
    const length = this.samples.length
    if (length === 0) return 0
    for (let i = 0; i < length; i += 1) {
      const value = ((this.samples[i] ?? 128) - 128) / 128
      sum += value * value
    }
    const rms = Math.sqrt(sum / length)
    return Math.max(0, Math.min(1, rms * 8))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    try {
      this.source?.disconnect?.()
    } catch {
      // Best effort.
    }
    try {
      void Promise.resolve(this.context.close?.()).catch(() => undefined)
    } catch {
      // Best effort.
    }
  }
}

interface CaptureBaseOptions {
  mediaDevices: MediaDevicesLike | null | undefined
  deviceId: string
  runtime: VoiceAudioRuntime
  onLevel?: (level: number) => void
  maxDurationMs: number
  onAutoStop: () => void
}

async function openCaptureStream(
  mediaDevices: MediaDevicesLike | null | undefined,
  deviceId: string,
): Promise<MicrophoneStreamResult> {
  return await openMicrophoneStream(mediaDevices, deviceId)
}

/** Opens the selected device and streams live input levels for the settings test. */
export class VoiceMeterCapture {
  readonly fellBack: boolean
  private readonly stream: MediaStream
  private readonly meter: LevelMeter
  private readonly levelTimer: ReturnType<typeof setInterval>
  private readonly limitTimer: ReturnType<typeof setTimeout>
  private peak = 0
  private disposed = false
  private result: DeviceTestResult | null = null

  private constructor(stream: MediaStream, meter: LevelMeter, fellBack: boolean, options: CaptureBaseOptions) {
    this.stream = stream
    this.meter = meter
    this.fellBack = fellBack
    this.levelTimer = setInterval(() => {
      if (this.disposed) return
      const level = this.meter.read()
      if (level > this.peak) this.peak = level
      options.onLevel?.(level)
    }, LEVEL_POLL_MS)
    this.limitTimer = setTimeout(() => {
      if (!this.disposed) options.onAutoStop()
    }, Math.max(1, options.maxDurationMs))
  }

  static async start(options: CaptureBaseOptions): Promise<VoiceMeterCapture> {
    const { stream, fellBack } = await openCaptureStream(options.mediaDevices, options.deviceId)
    try {
      const meter = new LevelMeter(stream, options.runtime)
      return new VoiceMeterCapture(stream, meter, fellBack, options)
    } catch (error) {
      stopMediaStream(stream)
      throw error
    }
  }

  stop(): DeviceTestResult {
    if (this.result !== null) return this.result
    if (!this.disposed) {
      this.disposed = true
      clearInterval(this.levelTimer)
      clearTimeout(this.limitTimer)
      this.meter.dispose()
      stopMediaStream(this.stream)
    }
    this.result = {
      hadSound: this.peak >= DEVICE_TEST_SOUND_THRESHOLD,
      peak: this.peak,
      fellBack: this.fellBack,
    }
    return this.result
  }

  cancel(): void {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.levelTimer)
    clearTimeout(this.limitTimer)
    this.meter.dispose()
    stopMediaStream(this.stream)
  }
}

/** Records microphone audio via MediaRecorder and decodes it to 16 kHz mono PCM. */
export class VoiceRecorderCapture {
  readonly fellBack: boolean
  private readonly stream: MediaStream
  private readonly runtime: VoiceAudioRuntime
  private readonly meter: LevelMeter
  private readonly recorder: MediaRecorderLike
  private readonly chunks: Blob[] = []
  private readonly levelTimer: ReturnType<typeof setInterval>
  private readonly limitTimer: ReturnType<typeof setTimeout>
  private readonly recorderStopped: Promise<void>
  private resolveRecorderStopped: (() => void) | null = null
  private stopPromise: Promise<RecordingResult> | null = null
  private stopRequested = false
  private disposed = false
  private cancelled = false

  private constructor(
    stream: MediaStream,
    runtime: VoiceAudioRuntime,
    meter: LevelMeter,
    recorder: MediaRecorderLike,
    fellBack: boolean,
    options: CaptureBaseOptions,
  ) {
    this.stream = stream
    this.runtime = runtime
    this.meter = meter
    this.recorder = recorder
    this.fellBack = fellBack
    this.recorderStopped = new Promise<void>((resolve) => {
      this.resolveRecorderStopped = resolve
    })
    recorder.ondataavailable = (event) => {
      if (event.data !== undefined && event.data !== null && event.data.size > 0) {
        this.chunks.push(event.data)
      }
    }
    recorder.onerror = () => {
      this.resolveRecorderStopped?.()
    }
    recorder.onstop = () => {
      this.resolveRecorderStopped?.()
    }
    recorder.start()
    this.levelTimer = setInterval(() => {
      if (this.disposed) return
      options.onLevel?.(this.meter.read())
    }, LEVEL_POLL_MS)
    this.limitTimer = setTimeout(() => {
      if (!this.disposed) options.onAutoStop()
    }, Math.max(1, options.maxDurationMs))
  }

  static async start(options: CaptureBaseOptions): Promise<VoiceRecorderCapture> {
    const { stream, fellBack } = await openCaptureStream(options.mediaDevices, options.deviceId)
    let meter: LevelMeter | null = null
    try {
      meter = new LevelMeter(stream, options.runtime)
      const recorder = options.runtime.createMediaRecorder(stream)
      if (recorder === null) {
        throw new VoiceError('unsupported', 'Audio recording is unavailable.')
      }
      return new VoiceRecorderCapture(stream, options.runtime, meter, recorder, fellBack, options)
    } catch (error) {
      try {
        meter?.dispose()
      } catch {
        // Best effort.
      }
      stopMediaStream(stream)
      throw error instanceof VoiceError ? error : new VoiceError('unknown', 'Audio capture failed.', { cause: error })
    }
  }

  private clearTimers(): void {
    clearInterval(this.levelTimer)
    clearTimeout(this.limitTimer)
  }

  private cleanup(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearTimers()
    try {
      this.meter.dispose()
    } catch {
      // Best effort.
    }
    stopMediaStream(this.stream)
    this.recorder.ondataavailable = null
    this.recorder.onstop = null
    this.recorder.onerror = null
    this.resolveRecorderStopped?.()
  }

  private async waitForRecorderStop(): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, RECORDER_STOP_FALLBACK_MS)
      void this.recorderStopped.then(finish)
    })
  }

  stop(): Promise<RecordingResult> {
    if (this.stopPromise !== null) return this.stopPromise
    const promise = (async () => {
      if (this.cancelled) throw new VoiceError('cancelled', 'Recording was cancelled.')
      this.clearTimers()
      try {
        if (this.recorder.state !== 'inactive') {
          this.stopRequested = true
          try {
            this.recorder.stop()
          } catch {
            // A recorder that never started may throw; fall through to chunks.
          }
        }
        if (this.stopRequested) await this.waitForRecorderStop()
        // The recording is complete: release the microphone input while decoding.
        stopMediaStream(this.stream)
        if (this.cancelled) throw new VoiceError('cancelled', 'Recording was cancelled.')
        const blob = new Blob(this.chunks, { type: this.recorder.mimeType || 'audio/webm' })
        let pcm = new Float32Array(0)
        if (blob.size > 0) {
          try {
            const buffer = await blob.arrayBuffer()
            const decoded = await this.runtime.decodeAudioData(this.meter.audioContext, buffer)
            pcm = new Float32Array(audioBufferToPcm16k(decoded))
          } catch (error) {
            throw new VoiceError('transcribe-failed', 'Audio could not be decoded.', { cause: error })
          }
        }
        const analysis = analyzePcm(pcm)
        return {
          pcm,
          durationMs: analysis.durationMs,
          audioSeconds: analysis.audioSeconds,
          hasSpeech: analysis.hasSpeech,
          fellBack: this.fellBack,
          rms: analysis.rms,
          peak: analysis.peak,
        }
      } finally {
        this.cleanup()
      }
    })()
    this.stopPromise = promise
    // Avoid an unhandled rejection when callers cancel before awaiting stop().
    promise.catch(() => undefined)
    return promise
  }

  cancel(): void {
    if (this.cancelled && this.disposed) return
    this.cancelled = true
    this.clearTimers()
    if (!this.disposed) {
      if (this.recorder.state !== 'inactive') {
        try {
          this.recorder.stop()
        } catch {
          // Best effort.
        }
      }
      this.cleanup()
    }
    this.resolveRecorderStopped?.()
  }
}
