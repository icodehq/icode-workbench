import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkerVoiceEngine, type WorkerLike } from './worker-engine'
import { waitForCondition } from './testing'

afterEach(() => {
  vi.restoreAllMocks()
})

class FakeWorker implements WorkerLike {
  messages: Array<{ message: Record<string, unknown>; transfer: Transferable[] }> = []
  terminated = 0
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  throwOnPost = false

  postMessage = vi.fn((message: unknown, transfer: Transferable[]) => {
    if (this.throwOnPost) throw new Error('post failed')
    this.messages.push({ message: message as Record<string, unknown>, transfer })
  })

  terminate = vi.fn(() => {
    this.terminated += 1
  })

  respond(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent)
  }

  fail(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }
}

function request(pcm: Float32Array = new Float32Array(16000).fill(0.1)) {
  return {
    pcm,
    language: 'auto' as const,
    modelId: 'whisper-base',
    modelBase: 'http://localhost/voice-models',
    dtypes: { wasm: 'q8', webgpu: 'fp16' },
    ort: { mjs: '/vendor/ort/mjs', wasm: '/vendor/ort/wasm' },
  }
}

function resultMessage(id: number, text = 'hello') {
  return {
    type: 'result',
    id,
    text,
    device: 'wasm',
    fallbackReason: 'WebGPU is not available in this environment.',
    loadMs: 100,
    inferenceMs: 250,
    audioSeconds: 1,
    language: 'en',
    detectedLanguage: 'en',
  }
}

describe('WorkerVoiceEngine', () => {
  it('transcribes in a lazily created worker and forwards progress/status', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
    })
    expect(workers).toHaveLength(0)
    const statuses: string[] = []
    const progress: number[] = []
    const pcm = new Float32Array(16000).fill(0.25)
    const promise = engine.transcribe({
      ...request(pcm),
      onStatus: (phase) => statuses.push(phase),
      onProgress: (value) => progress.push(value.percent ?? -1),
    })
    expect(workers).toHaveLength(1)
    const worker = workers[0]!
    expect(worker.messages).toHaveLength(1)
    const sent = worker.messages[0]!
    expect(sent.message.type).toBe('transcribe')
    expect(sent.message.language).toBe('auto')
    expect(sent.message.modelId).toBe('whisper-base')
    expect(sent.transfer).toHaveLength(1)
    expect(sent.transfer[0]).toBeInstanceOf(ArrayBuffer)
    expect(pcm.length).toBe(16000)
    const id = sent.message.id as number
    worker.respond({ type: 'status', id, phase: 'loading' })
    worker.respond({ type: 'progress', id, progress: { percent: 42, loaded: 42, total: 100 } })
    worker.respond({ type: 'status', id, phase: 'transcribing' })
    worker.respond(resultMessage(id, 'hello'))
    const result = await promise
    expect(result).toMatchObject({
      text: 'hello',
      device: 'wasm',
      loadMs: 100,
      inferenceMs: 250,
      audioSeconds: 1,
      detectedLanguage: 'en',
    })
    expect(statuses).toEqual(['loading', 'transcribing'])
    expect(progress).toEqual([42])
    expect(worker.terminated).toBe(0)
    engine.dispose()
    expect(worker.terminated).toBe(1)
  })

  it('maps worker errors to VoiceError and rebuilds the worker on the next attempt', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
    })
    const first = engine.transcribe(request())
    const worker = workers[0]!
    const id = worker.messages[0]!.message.id as number
    worker.respond({ type: 'error', id, code: 'model-load-failed', message: 'boom' })
    await expect(first).rejects.toMatchObject({ code: 'model-load-failed', message: 'boom' })
    expect(worker.terminated).toBe(1)
    expect(engine.lastWorkerError).toBe('boom')

    const second = engine.transcribe(request())
    expect(workers).toHaveLength(2)
    const next = workers[1]!
    next.respond(resultMessage(next.messages[0]!.message.id as number, 'again'))
    await expect(second).resolves.toMatchObject({ text: 'again' })
  })

  it('rejects a second concurrent transcribe and times out hung workers', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
      minTimeoutMs: 25,
      maxTimeoutMs: 25,
      timeoutPerAudioSecondMs: 0,
    })
    const first = engine.transcribe(request())
    await expect(engine.transcribe(request())).rejects.toMatchObject({ code: 'busy' })
    await expect(first).rejects.toMatchObject({ code: 'timeout' })
    expect(workers[0]?.terminated).toBe(1)
  })

  it('cancels by terminating the worker and rejecting the pending request', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
    })
    const promise = engine.transcribe(request())
    engine.cancel()
    await expect(promise).rejects.toMatchObject({ code: 'cancelled' })
    expect(workers[0]?.terminated).toBe(1)
    const next = engine.transcribe(request())
    expect(workers).toHaveLength(2)
    const worker = workers[1]!
    worker.respond(resultMessage(worker.messages[0]!.message.id as number))
    await expect(next).resolves.toMatchObject({ text: 'hello' })
  })

  it('surfaces worker crashes and postMessage failures as transcription errors', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
    })
    const crashed = engine.transcribe(request())
    workers[0]?.fail('worker crashed')
    await expect(crashed).rejects.toMatchObject({ code: 'transcribe-failed', message: 'worker crashed' })
    expect(workers[0]?.terminated).toBe(1)

    const blockedWorkers: FakeWorker[] = []
    const blockedEngine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        worker.throwOnPost = true
        blockedWorkers.push(worker)
        return worker
      },
    })
    await expect(blockedEngine.transcribe(request())).rejects.toMatchObject({ code: 'transcribe-failed' })
    expect(blockedWorkers[0]?.terminated).toBe(1)
  })

  it('terminates idle workers and rejects pending work on dispose', async () => {
    const workers: FakeWorker[] = []
    const engine = new WorkerVoiceEngine({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
      idleTimeoutMs: 20,
    })
    const promise = engine.transcribe(request())
    const worker = workers[0]!
    worker.respond(resultMessage(worker.messages[0]!.message.id as number))
    await promise
    await waitForCondition(() => worker.terminated === 1)

    const pending = engine.transcribe(request())
    expect(workers).toHaveLength(2)
    const second = workers[1]!
    second.throwOnPost = false
    engine.dispose()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(second.terminated).toBe(1)
  })
})
