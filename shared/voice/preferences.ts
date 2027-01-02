import { useSyncExternalStore } from 'react'

import type { VoiceLanguage, VoicePreferences } from './types'

export const VOICE_PREFERENCES_KEY = 'icode.voice.preferences'
export const VOICE_PREFERENCES_EVENT = 'icode:voice-preferences-change'

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = Object.freeze({
  enabled: true,
  deviceId: '',
  deviceLabel: '',
  language: 'auto',
})

function isLanguage(value: unknown): value is VoiceLanguage {
  return value === 'auto' || value === 'zh' || value === 'en'
}

function parsePreferences(raw: string | null): VoicePreferences {
  if (raw === null || raw === '') return DEFAULT_VOICE_PREFERENCES
  try {
    const value: unknown = JSON.parse(raw)
    if (value === null || typeof value !== 'object') return DEFAULT_VOICE_PREFERENCES
    const record = value as Record<string, unknown>
    return {
      enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_VOICE_PREFERENCES.enabled,
      deviceId: typeof record.deviceId === 'string' ? record.deviceId : '',
      deviceLabel: typeof record.deviceLabel === 'string' ? record.deviceLabel : '',
      language: isLanguage(record.language) ? record.language : 'auto',
    }
  } catch {
    return DEFAULT_VOICE_PREFERENCES
  }
}

let memoryRaw: string | null = null
let cachedRaw: string | null = null
let cachedPreferences: VoicePreferences = DEFAULT_VOICE_PREFERENCES

function readRaw(): string | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage.getItem(VOICE_PREFERENCES_KEY)
    }
  } catch {
    // Per-window preference only.
  }
  return memoryRaw
}

function writeRaw(value: string): void {
  memoryRaw = value
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      window.localStorage.setItem(VOICE_PREFERENCES_KEY, value)
    }
  } catch {
    // Per-window preference only.
  }
}

/** Stable snapshot: only returns a new object when the stored raw value changes. */
export function getVoicePreferencesSnapshot(): VoicePreferences {
  const raw = readRaw()
  if (raw !== cachedRaw) {
    cachedRaw = raw
    cachedPreferences = parsePreferences(raw)
  }
  return cachedPreferences
}

export function updateVoicePreferences(patch: Partial<VoicePreferences>): VoicePreferences {
  const current = getVoicePreferencesSnapshot()
  const next: VoicePreferences = {
    ...current,
    ...patch,
    language: isLanguage(patch.language ?? current.language) ? (patch.language ?? current.language) : current.language,
  }
  writeRaw(JSON.stringify(next))
  cachedRaw = readRaw()
  cachedPreferences = next
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(VOICE_PREFERENCES_EVENT))
  }
  return next
}

export function subscribeVoicePreferences(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent): void => {
    if (event.key === VOICE_PREFERENCES_KEY) listener()
  }
  window.addEventListener(VOICE_PREFERENCES_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(VOICE_PREFERENCES_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** Re-render the caller when local voice preferences change. */
export function useVoicePreferences(): VoicePreferences {
  return useSyncExternalStore(
    subscribeVoicePreferences,
    getVoicePreferencesSnapshot,
    getVoicePreferencesSnapshot,
  )
}

/** Test helper: clear in-memory cache after touching localStorage directly. */
export function resetVoicePreferencesCacheForTests(): void {
  cachedRaw = null
  cachedPreferences = DEFAULT_VOICE_PREFERENCES
  memoryRaw = null
}
