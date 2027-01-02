import { VoiceError, type VoiceEngine, type VoiceEngineRequest, type VoiceEngineResult } from './types'
import { isVoiceWorkerResponse, type VoiceWorkerResponse } from './worker-protocol'

export interface WorkerLike {
  postMessage: (message: unknown, transfer: Transferable[]) => void
  terminate: () => void
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

export interface WorkerVoiceEngineOptions {
  createWorker: () => WorkerLike
  /** Terminate an idle worker so its ONNX sessions release model memory. */
  idleTimeoutMs?: number
  timeoutPerAudioSecondMs?: number
  minTimeoutMs?: number
  maxTimeoutMs?: number
}

interface PendingRequest {
  id: number
  resolve: (result: VoiceEngineResult) => void
  reject: (error: VoiceError) => void
  timer: ReturnType<typeof setTimeout>
  onProgress: VoiceEngineRequest['onProgress']
  onStatus: VoiceEngineRequest['onStatus']
}

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
const DEFAULT_MIN_TIMEOUT_MS = 60_000
const DEFAULT_TIMEOUT_PER_AUDIO_SECOND_MS = 15_000
const DEFAULT_MAX_TIMEOUT_MS = 5 * 60_000

/**
 * Renderer-side Whisper engine. Each transcribe runs in a module worker so
 * model loading and inference never block the UI thread; cancel/error/timeout
 * terminate the worker and the next attempt rebuilds it cleanly.
 */
export class WorkerVoiceEngine implements VoiceEngine {
  private readonly createWorker: () => WorkerLike
  private readonly idleTimeoutMs: number
  private readonly timeoutPerAudioSecondMs: number
  private readonly minTimeoutMs: number
  private readonly maxTimeoutMs: number
  private worker: WorkerLike | null = null
  private pending: PendingRequest | null = null
  private nextId = 1
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly workerErrors: string[] = []

  constructor(options: WorkerVoiceEngineOptions) {
    this.createWorker = options.createWorker
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.timeoutPerAudioSecondMs = options.timeoutPerAudioSecondMs ?? DEFAULT_TIMEOUT_PER_AUDIO_SECOND_MS
    this.minTimeoutMs = options.minTimeoutMs ?? DEFAULT_MIN_TIMEOUT_MS
    this.maxTimeoutMs = options.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS
  }

  /** Last worker-level failure, for diagnostics (never contains audio/text). */
  get lastWorkerError(): string | null {
    return this.workerErrors.length === 0 ? null : this.workerErrors[this.workerErrors.length - 1] ?? null
  }

  private ensureWorker(): WorkerLike {
    if (this.worker !== null) return this.worker
    const worker = this.createWorker()
    worker.onmessage = (event) => {
      this.handleMessage(worker, event.data)
    }
    worker.onerror = (event) => {
      const message = typeof event.message === 'string' && event.message !== ''
        ? event.message
        : 'The voice worker stopped unexpectedly.'
      this.failWorker(worker, new VoiceError('transcribe-failed', message))
    }
    this.worker = worker
    return worker
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdle(): void {
    this.clearIdleTimer()
    if (!Number.isFinite(this.idleTimeoutMs) || this.idleTimeoutMs <= 0) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.pending === null) this.resetWorker()
    }, this.idleTimeoutMs)
  }

  private resetWorker(): void {
    const worker = this.worker
    this.worker = null
    this.clearIdleTimer()
    if (worker !== null) {
      worker.onmessage = null
      worker.onerror = null
      try {
        worker.terminate()
      } catch {
        // Already stopped.
      }
    }
  }

  private settlePending(error: VoiceError | null, result?: VoiceEngineResult): void {
    const pending = this.pending
    if (pending === null) return
    this.pending = null
    clearTimeout(pending.timer)
    if (error !== null) pending.reject(error)
    else if (result !== undefined) pending.resolve(result)
    this.scheduleIdle()
  }

  private recordWorkerError(message: string): void {
    this.workerErrors.push(message)
    if (this.workerErrors.length > 8) this.workerErrors.shift()
  }

  private failWorker(worker: WorkerLike, error: VoiceError): void {
    if (this.worker !== worker) return
    this.recordWorkerError(error.message)
    this.resetWorker()
    this.settlePending(error)
  }

  private handleMessage(worker: WorkerLike, data: unknown): void {
    if (this.worker !== worker) return
    if (!isVoiceWorkerResponse(data)) return
    const message: VoiceWorkerResponse = data
    const pending = this.pending
    if (pending === null || pending.id !== message.id) return
    switch (message.type) {
      case 'status':
        pending.onStatus?.(message.phase)
        return
      case 'progress':
        pending.onProgress?.(message.progress)
        return
      case 'result':
        this.settlePending(null, {
          text: typeof message.text === 'string' ? message.text : '',
          device: message.device,
          fallbackReason: message.fallbackReason,
          loadMs: message.loadMs,
          inferenceMs: message.inferenceMs,
          audioSeconds: message.audioSeconds,
          language: message.language,
          detectedLanguage: message.detectedLanguage,
        })
        return
      case 'error': {
        const code = message.code
        const error = new VoiceError(code, message.message)
        this.recordWorkerError(message.message)
        // A worker error leaves the runtime in an unknown state; rebuild it next time.
        this.resetWorker()
        this.settlePending(error)
        return
      }
    }
  }

  transcribe(request: VoiceEngineRequest): Promise<VoiceEngineResult> {
    if (this.pending !== null) {
      return Promise.reject(new VoiceError('busy', 'A voice transcription is already running.'))
    }
    const audioSeconds = request.pcm.length / 16000
    const timeoutMs = Math.min(
      this.maxTimeoutMs,
      Math.max(this.minTimeoutMs, Math.round(audioSeconds * this.timeoutPerAudioSecondMs)),
    )
    let worker: WorkerLike
    try {
      worker = this.ensureWorker()
    } catch (error) {
      return Promise.reject(new VoiceError('model-load-failed', 'The voice worker could not start.', { cause: error }))
    }
    this.clearIdleTimer()
    const id = this.nextId
    this.nextId += 1
    const pcm = request.pcm.slice()
    return new Promise<VoiceEngineResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.id !== id) return
        const error = new VoiceError('timeout', 'Speech recognition timed out.')
        this.resetWorker()
        this.settlePending(error)
      }, timeoutMs)
      this.pending = {
        id,
        resolve,
        reject,
        timer,
        onProgress: request.onProgress,
        onStatus: request.onStatus,
      }
      try {
        const transfer = pcm.buffer instanceof ArrayBuffer ? [pcm.buffer] : []
        worker.postMessage({
          type: 'transcribe',
          id,
          pcm,
          language: request.language,
          modelId: request.modelId,
          modelBase: request.modelBase,
          dtypes: request.dtypes,
          ort: request.ort,
        }, transfer)
      } catch (error) {
        this.resetWorker()
        this.settlePending(new VoiceError('transcribe-failed', 'The voice worker could not be reached.', { cause: error }))
      }
    })
  }

  cancel(): void {
    if (this.pending !== null) {
      this.resetWorker()
      this.settlePending(new VoiceError('cancelled', 'Voice input was cancelled.'))
      return
    }
    this.scheduleIdle()
  }

  dispose(): void {
    this.clearIdleTimer()
    if (this.pending !== null) {
      this.resetWorker()
      this.settlePending(new VoiceError('cancelled', 'Voice input was cancelled.'))
      return
    }
    this.resetWorker()
  }
}
