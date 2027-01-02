/**
 * Whisper worker: loads @huggingface/transformers lazily, prefers WebGPU
 * (fp16 manifest files) and falls back to single-thread WASM (q8 files) when
 * WebGPU is unavailable or model initialization fails.
 *
 * Audio arrives as 16 kHz mono Float32 PCM, is transcribed in memory, and is
 * never written to disk or posted anywhere except the final text.
 */
import type { VoiceWorkerRequest, VoiceWorkerResponse } from '@shared/voice/worker-protocol'
import type { VoiceEngineDevice, VoiceEnginePhase, VoiceErrorCode, VoiceModelDtypes } from '@shared/voice/types'

interface WorkerScope {
  postMessage: (message: unknown, transfer?: Transferable[]) => void
  onmessage: ((event: { data: unknown }) => void) | null
  close?: () => void
}

const scope = globalThis as unknown as WorkerScope

type Transformers = typeof import('@huggingface/transformers')

interface TranscriptPipeline {
  (audio: Float32Array, options?: Record<string, unknown>): Promise<{ text?: string }>
  model?: {
    dispose?: () => Promise<unknown> | unknown
    generate?: (options: Record<string, unknown>) => Promise<unknown>
    generation_config?: {
      is_multilingual?: boolean
      decoder_start_token_id?: number
      lang_to_id?: Record<string, number>
    }
  }
  processor?: ((audio: Float32Array) => Promise<{ input_features?: unknown }>) & {
    feature_extractor?: unknown
  }
  tokenizer?: unknown
}

interface LoadedPipeline {
  pipeline: TranscriptPipeline
  device: VoiceEngineDevice
  fallbackReason: string | null
  loadMs: number
  modelId: string
  modelBase: string
  dtypesKey: string
}

let transformers: Transformers | null = null
let loaded: LoadedPipeline | null = null
let queue: Promise<void> = Promise.resolve()
let activeId = 0

function post(message: VoiceWorkerResponse): void {
  scope.postMessage(message)
}

function status(id: number, phase: VoiceEnginePhase): void {
  post({ type: 'status', id, phase })
}

function errorCodeFor(stage: 'load' | 'transcribe'): VoiceErrorCode {
  return stage === 'load' ? 'model-load-failed' : 'transcribe-failed'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function rootPathOf(value: string): string {
  try {
    const url = new URL(value)
    return url.pathname.replace(/\/+$/u, '') || '/'
  } catch {
    return value.replace(/\/+$/u, '') || '/'
  }
}

async function loadTransformers(): Promise<Transformers> {
  if (transformers !== null) return transformers
  const mod = await import('@huggingface/transformers')
  mod.env.allowRemoteModels = false
  mod.env.allowLocalModels = true
  mod.env.useBrowserCache = false
  mod.env.useFSCache = false
  mod.env.useWasmCache = false
  try {
    mod.env.logLevel = mod.LogLevel?.ERROR ?? 40
  } catch {
    // Older/newer builds may not export LogLevel.
  }
  transformers = mod
  return mod
}

function configureRuntime(
  mod: Transformers,
  request: { modelBase: string; ort: { mjs: string; wasm: string } },
): void {
  mod.env.allowRemoteModels = false
  mod.env.allowLocalModels = true
  mod.env.localModelPath = rootPathOf(request.modelBase)
  mod.env.useBrowserCache = false
  mod.env.useFSCache = false
  mod.env.useWasmCache = false
  const wasm = mod.env.backends.onnx.wasm
  if (wasm !== undefined) {
    wasm.wasmPaths = { mjs: request.ort.mjs, wasm: request.ort.wasm }
    wasm.numThreads = 1
    wasm.proxy = false
  }
}

async function webgpuUsable(): Promise<boolean> {
  try {
    const gpu = (globalThis as unknown as {
      navigator?: { gpu?: { requestAdapter?: () => Promise<unknown> } }
    }).navigator?.gpu
    if (gpu === undefined || typeof gpu.requestAdapter !== 'function') return false
    const adapter = await gpu.requestAdapter()
    return adapter !== null && adapter !== undefined
  } catch {
    return false
  }
}

interface LoadCallbacks {
  onProgress: (progress: { loaded?: number; total?: number; percent?: number; file?: string }) => void
}

async function createPipeline(
  mod: Transformers,
  request: PipelineRequest,
  device: VoiceEngineDevice,
  dtype: string,
  callbacks: LoadCallbacks,
): Promise<TranscriptPipeline> {
  const pipe = await mod.pipeline('automatic-speech-recognition', request.modelId, {
    dtype,
    device,
    progress_callback: (info: unknown) => {
      const record = info !== null && typeof info === 'object' ? info as Record<string, unknown> : {}
      const statusValue = typeof record.status === 'string' ? record.status : ''
      const loaded = typeof record.loaded === 'number' ? record.loaded : undefined
      const total = typeof record.total === 'number' ? record.total : undefined
      const file = typeof record.file === 'string' ? record.file : undefined
      if (statusValue === 'progress_total') {
        const progress = typeof record.progress === 'number' ? record.progress : undefined
        callbacks.onProgress({ loaded, total, percent: progress, file })
      } else if (statusValue === 'progress') {
        const percent = loaded !== undefined && total !== undefined && total > 0
          ? (loaded / total) * 100
          : undefined
        callbacks.onProgress({ loaded, total, percent, file })
      }
    },
  } as Parameters<Transformers['pipeline']>[2])
  return pipe as unknown as TranscriptPipeline
}

interface PipelineRequest {
  modelId: string
  modelBase: string
  dtypes: VoiceModelDtypes
  ort: { mjs: string; wasm: string }
}

function dtypesKey(request: PipelineRequest): string {
  return `${request.modelId}|${request.modelBase}|${request.dtypes.wasm}|${request.dtypes.webgpu ?? ''}|${request.ort.mjs}|${request.ort.wasm}`
}

async function ensurePipeline(
  mod: Transformers,
  request: PipelineRequest,
  callbacks: LoadCallbacks,
): Promise<LoadedPipeline> {
  const key = dtypesKey(request)
  if (loaded !== null && loaded.modelId === request.modelId && loaded.modelBase === request.modelBase && loaded.dtypesKey === key) {
    return { ...loaded, loadMs: 0 }
  }
  if (loaded !== null) {
    try {
      await loaded.pipeline.model?.dispose?.()
    } catch {
      // Best effort; the worker can still replace the reference.
    }
    loaded = null
  }
  const started = performance.now()
  let fallbackReason: string | null = null
  let pipeline: TranscriptPipeline | null = null
  let device: VoiceEngineDevice = 'wasm'

  const canTryWebgpu = await webgpuUsable()
  if (canTryWebgpu) {
    try {
      pipeline = await createPipeline(mod, request, 'webgpu', request.dtypes.webgpu ?? request.dtypes.wasm, callbacks)
      device = 'webgpu'
    } catch (error) {
      fallbackReason = `WebGPU initialization failed: ${errorMessage(error)}`
      pipeline = null
    }
  } else {
    fallbackReason = 'WebGPU is not available in this environment.'
  }
  if (pipeline === null) {
    try {
      pipeline = await createPipeline(mod, request, 'wasm', request.dtypes.wasm, callbacks)
      device = 'wasm'
    } catch (error) {
      throw new Error(`Whisper model failed to load: ${errorMessage(error)}`)
    }
  }
  const loadMs = Math.round(performance.now() - started)
  if (fallbackReason !== null) {
    // Diagnostics only: device choice and failure text, never audio or transcripts.
    console.info('[voice] using WASM fallback:', fallbackReason)
  }
  loaded = {
    pipeline,
    device,
    fallbackReason,
    loadMs,
    modelId: request.modelId,
    modelBase: request.modelBase,
    dtypesKey: key,
  }
  return loaded
}

async function detectLanguage(pipe: TranscriptPipeline, pcm: Float32Array): Promise<string | null> {
  const model = pipe.model
  const processor = pipe.processor
  if (model === undefined || processor === undefined) return null
  if (typeof model.generate !== 'function' || typeof processor !== 'function') return null
  const config = model.generation_config
  if (config?.is_multilingual !== true || config.lang_to_id === undefined) return null
  const startToken = config.decoder_start_token_id
  if (typeof startToken !== 'number') return null
  const inputs = await processor(pcm)
  if (inputs.input_features === undefined) return null
  const outputs = await model.generate({
    inputs: inputs.input_features,
    decoder_input_ids: [startToken],
    max_new_tokens: 1,
    return_timestamps: false,
  }) as { tolist?: () => unknown }
  const list = typeof outputs?.tolist === 'function' ? outputs.tolist() : null
  if (!Array.isArray(list) || !Array.isArray(list[0])) return null
  const sequence = list[0] as unknown[]
  const last = sequence.length > 0 ? Number(sequence[sequence.length - 1]) : Number.NaN
  if (!Number.isFinite(last)) return null
  for (const [token, id] of Object.entries(config.lang_to_id)) {
    if (id === last) {
      const match = /^<\|([^|]+)\|>$/u.exec(token)
      return match === null ? null : match[1] ?? null
    }
  }
  return null
}

async function transcribe(request: Extract<VoiceWorkerRequest, { type: 'transcribe' }>): Promise<void> {
  const id = request.id
  try {
    status(id, 'loading')
    let mod: Transformers
    try {
      mod = await loadTransformers()
      configureRuntime(mod, request)
    } catch (error) {
      throw new Error(`Transformers runtime failed to load: ${errorMessage(error)}`)
    }
    let model: LoadedPipeline
    try {
      model = await ensurePipeline(mod, request, {
        onProgress: (progress) => post({ type: 'progress', id, progress }),
      })
    } catch (error) {
      post({ type: 'error', id, code: errorCodeFor('load'), message: errorMessage(error) })
      return
    }
    if (activeId !== id) return
    const started = performance.now()
    try {
      let language: string
      let detectedLanguage: string | null = null
      if (request.language === 'auto') {
        status(id, 'detecting')
        try {
          detectedLanguage = await detectLanguage(model.pipeline, request.pcm)
        } catch {
          detectedLanguage = null
        }
        language = detectedLanguage ?? 'en'
      } else {
        language = request.language
      }
      status(id, 'transcribing')
      const output = await model.pipeline(request.pcm, { language, task: 'transcribe' })
      if (activeId !== id) return
      const inferenceMs = Math.round(performance.now() - started)
      const text = typeof output?.text === 'string' ? output.text.trim() : ''
      const audioSeconds = request.pcm.length / 16000
      post({
        type: 'result',
        id,
        text,
        device: model.device,
        fallbackReason: model.fallbackReason,
        loadMs: model.loadMs,
        inferenceMs,
        audioSeconds,
        language,
        detectedLanguage,
      })
    } catch (error) {
      post({ type: 'error', id, code: errorCodeFor('transcribe'), message: errorMessage(error) })
    }
  } catch (error) {
    post({ type: 'error', id, code: 'model-load-failed', message: errorMessage(error) })
  }
}

scope.onmessage = (event: { data: unknown }) => {
  const message = event.data as VoiceWorkerRequest | null
  if (message === null || typeof message !== 'object') return
  if (message.type === 'dispose') {
    activeId = 0
    loaded = null
    scope.close?.()
    return
  }
  if (message.type !== 'transcribe') return
  activeId = message.id
  queue = queue.then(() => transcribe(message)).catch(() => undefined)
}
