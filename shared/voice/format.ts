/** Display helpers shared by the Settings voice card and composer voice bar. */

export function formatVoiceBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** `m:ss` recorder timer. */
export function formatVoiceTimer(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatVoiceSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0.0s'
  const seconds = ms / 1000
  return `${seconds >= 10 ? Math.round(seconds) : seconds.toFixed(1)}s`
}

export function formatVoiceRealTime(ms: number, audioSeconds: number): string {
  if (!Number.isFinite(ms) || !Number.isFinite(audioSeconds) || audioSeconds <= 0) return '—'
  const ratio = (ms / 1000) / audioSeconds
  return `${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}×`
}
