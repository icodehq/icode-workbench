/**
 * Lazily instantiated module worker. Vite emits the worker (and its dynamic
 * transformers.js/ONNX chunks) as separate files; nothing is loaded until the
 * first transcription starts.
 */
export function createVoiceWorker(): Worker {
  return new Worker(new URL('./voice.worker.ts', import.meta.url), {
    type: 'module',
    name: 'icode-voice',
  })
}
