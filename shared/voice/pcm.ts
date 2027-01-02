/** Audio shaping for Whisper: mono 16 kHz Float32 PCM in the range [-1, 1]. */

export const TARGET_SAMPLE_RATE = 16000

export interface AudioBufferLike {
  numberOfChannels: number
  length: number
  sampleRate: number
  getChannelData: (channel: number) => Float32Array
}

export interface PcmAnalysis {
  durationMs: number
  audioSeconds: number
  rms: number
  peak: number
  maxFrameRms: number
  hasSpeech: boolean
}

export const MIN_SPEECH_MS = 300
export const SPEECH_RMS_THRESHOLD = 0.006

/** Mix all channels to mono and resample to 16 kHz with linear interpolation. */
export function audioBufferToPcm16k(buffer: AudioBufferLike): Float32Array {
  const channels = Math.max(1, buffer.numberOfChannels)
  const length = Math.max(0, buffer.length)
  const mono = new Float32Array(length)
  for (let channel = 0; channel < channels; channel += 1) {
    const data = buffer.getChannelData(channel)
    const count = Math.min(length, data.length)
    for (let i = 0; i < count; i += 1) {
      mono[i] = (mono[i] ?? 0) + (data[i] ?? 0)
    }
  }
  if (channels > 1) {
    for (let i = 0; i < length; i += 1) mono[i] = (mono[i] ?? 0) / channels
  }
  const sourceRate = buffer.sampleRate > 0 ? buffer.sampleRate : TARGET_SAMPLE_RATE
  if (sourceRate === TARGET_SAMPLE_RATE) return mono
  return resampleLinear(mono, sourceRate, TARGET_SAMPLE_RATE)
}

export function resampleLinear(
  input: Float32Array,
  sourceRate: number,
  targetRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0 || sourceRate <= 0 || targetRate <= 0) return new Float32Array(0)
  if (sourceRate === targetRate) return input.slice()
  const ratio = sourceRate / targetRate
  const outputLength = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(outputLength)
  const last = input.length - 1
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio
    const lower = Math.floor(position)
    const upper = Math.min(last, lower + 1)
    const weight = position - lower
    const a = input[Math.min(last, lower)] ?? 0
    const b = input[upper] ?? a
    output[i] = a + (b - a) * weight
  }
  return output
}

function frameRms(pcm: Float32Array, start: number, end: number): number {
  if (end <= start) return 0
  let sum = 0
  for (let i = start; i < end; i += 1) {
    const sample = pcm[i] ?? 0
    sum += sample * sample
  }
  return Math.sqrt(sum / (end - start))
}

/**
 * Silence/short-recording gate before invoking the model. Uses the loudest
 * 30 ms frame so a short phrase inside a longer quiet clip still counts.
 */
export function analyzePcm(pcm: Float32Array, sampleRate: number = TARGET_SAMPLE_RATE): PcmAnalysis {
  const length = pcm.length
  const audioSeconds = sampleRate > 0 ? length / sampleRate : 0
  const durationMs = Math.round(audioSeconds * 1000)
  if (length === 0) {
    return { durationMs: 0, audioSeconds: 0, rms: 0, peak: 0, maxFrameRms: 0, hasSpeech: false }
  }
  let sumSquares = 0
  let peak = 0
  for (let i = 0; i < length; i += 1) {
    const sample = Math.abs(pcm[i] ?? 0)
    if (sample > peak) peak = sample
    sumSquares += sample * sample
  }
  const rms = Math.sqrt(sumSquares / length)
  const frameSize = Math.max(1, Math.round(sampleRate * 0.03))
  let maxFrameRms = 0
  for (let start = 0; start < length; start += frameSize) {
    const value = frameRms(pcm, start, Math.min(length, start + frameSize))
    if (value > maxFrameRms) maxFrameRms = value
  }
  return {
    durationMs,
    audioSeconds,
    rms,
    peak,
    maxFrameRms,
    hasSpeech: durationMs >= MIN_SPEECH_MS && maxFrameRms >= SPEECH_RMS_THRESHOLD,
  }
}
