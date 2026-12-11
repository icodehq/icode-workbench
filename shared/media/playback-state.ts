/**
 * In-memory playback state for media previews.
 *
 * Volume, mute, position, and rate are remembered per preview tab while the
 * app stays open. Nothing is persisted across restarts.
 */

export interface MediaPlaybackState {
  volume: number
  muted: boolean
  position: number
  rate: number
}

const MAX_STATES = 64
const states = new Map<string, MediaPlaybackState>()

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function sanitize(state: MediaPlaybackState): MediaPlaybackState {
  return {
    volume: clamp(finite(state.volume, 1), 0, 1),
    muted: state.muted === true,
    position: Math.max(0, finite(state.position, 0)),
    rate: clamp(finite(state.rate, 1), 0.25, 4),
  }
}

export function readPlaybackState(key: string): MediaPlaybackState | null {
  const state = states.get(key)
  if (state === undefined) return null
  // Refresh insertion order for LRU eviction.
  states.delete(key)
  states.set(key, state)
  return { ...state }
}

export function writePlaybackState(key: string, state: MediaPlaybackState): void {
  states.delete(key)
  states.set(key, sanitize(state))
  while (states.size > MAX_STATES) {
    const oldest = states.keys().next().value
    if (oldest === undefined) break
    states.delete(oldest)
  }
}

export function resetPlaybackStatesForTests(): void {
  states.clear()
}

export const MAX_MEDIA_PLAYBACK_STATES = MAX_STATES
