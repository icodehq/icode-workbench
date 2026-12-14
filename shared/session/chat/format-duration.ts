/** Compact duration for reasoning and turn summaries ("2s", "1m 5s", "1h 2m 3s"). */
export function formatChatDuration(ms: number): string {
  const totalSeconds = Number.isFinite(ms) ? Math.max(1, Math.floor(ms / 1000)) : 1
  if (totalSeconds < 60) return `${String(totalSeconds)}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${String(minutes)}m ${String(seconds)}s`
  const hours = Math.floor(minutes / 60)
  return `${String(hours)}h ${String(minutes % 60)}m ${String(seconds)}s`
}
