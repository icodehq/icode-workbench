import type {
  VoiceEngineDevice,
  VoiceEnginePhase,
  VoiceErrorCode,
  VoiceLanguage,
  VoiceModelDtypes,
  VoiceProgress,
} from './types'

/** Messages from the renderer to the Whisper worker. PCM is transferred. */
export type VoiceWorkerRequest =
  | {
      type: 'transcribe'
      id: number
      pcm: Float32Array
      language: VoiceLanguage
      modelId: string
      /** Origin-relative or absolute base URL that serves `/voice-models/<id>/...`. */
      modelBase: string
      dtypes: VoiceModelDtypes
      ort: { mjs: string; wasm: string }
    }
  | { type: 'dispose' }

/** Messages from the Whisper worker back to the renderer. */
export type VoiceWorkerResponse =
  | { type: 'status'; id: number; phase: VoiceEnginePhase }
  | { type: 'progress'; id: number; progress: VoiceProgress }
  | {
      type: 'result'
      id: number
      text: string
      device: VoiceEngineDevice
      fallbackReason: string | null
      loadMs: number
      inferenceMs: number
      audioSeconds: number
      language: string
      detectedLanguage: string | null
    }
  | { type: 'error'; id: number; code: VoiceErrorCode; message: string }

export function isVoiceWorkerResponse(value: unknown): value is VoiceWorkerResponse {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'number') return false
  return record.type === 'status'
    || record.type === 'progress'
    || record.type === 'result'
    || record.type === 'error'
}
