import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useVoiceActiveOwner, useVoiceController, useVoiceModelStatus } from './context'
import { getVoicePreferencesSnapshot, useVoicePreferences } from './preferences'
import {
  VoiceError,
  type VoiceEnginePhase,
  type VoiceErrorCode,
  type VoiceModelStatus,
  type VoiceSession,
} from './types'

export type ComposerVoiceView =
  | { kind: 'idle' }
  | { kind: 'model' }
  | { kind: 'model-ready' }
  | { kind: 'recording'; startedAt: number | null }
  | { kind: 'transcribing' }
  | { kind: 'error'; error: VoiceError; canRetrySession: boolean }

export interface UseComposerVoiceOptions {
  /** Composer can accept inserted text (session/room not disabled). */
  disabled: boolean
  /** Session/room tab visibility; hidden surfaces cancel immediately. */
  visible: boolean
  /** Identity of the current session/room; changes cancel and reset. */
  scopeKey: string
  insertText: (text: string) => boolean
}

export interface ComposerVoiceController {
  visible: boolean
  view: ComposerVoiceView
  modelStatus: VoiceModelStatus | null
  elapsedMs: number
  enginePhase: VoiceEnginePhase | null
  progressPercent: number | null
  fallbackNotice: boolean
  busy: boolean
  micDisabled: boolean
  downloading: boolean
  downloadError: string | null
  toggleMic: () => void
  cancel: () => void
  retry: () => void
  closeError: () => void
  closeModelPrompt: () => void
  downloadModel: () => void
  cancelDownload: () => void
  openSettings: () => void
}

/**
 * Composer voice state machine shared by session/bot/group chats. It reuses the
 * single app-wide VoiceController so Settings tests and composers stay mutually
 * exclusive, and it never auto-sends: transcripts are inserted at the caret.
 */
export function useComposerVoice(options: UseComposerVoiceOptions): ComposerVoiceController {
  const { disabled, visible, scopeKey } = options
  const controller = useVoiceController()
  const modelStatus = useVoiceModelStatus()
  const activeOwner = useVoiceActiveOwner()
  const preferences = useVoicePreferences()
  const insertRef = useRef(options.insertText)
  insertRef.current = options.insertText
  const sessionRef = useRef<VoiceSession | null>(null)
  const checkingRef = useRef(false)
  const checkTokenRef = useRef(0)
  const mountedRef = useRef(true)
  const lastScopeRef = useRef(scopeKey)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const enabledRef = useRef(preferences.enabled)
  enabledRef.current = preferences.enabled
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const controllerRef = useRef(controller)
  controllerRef.current = controller
  const [view, setView] = useState<ComposerVoiceView>({ kind: 'idle' })
  const [elapsedMs, setElapsedMs] = useState(0)
  const [enginePhase, setEnginePhase] = useState<VoiceEnginePhase | null>(null)
  const [progressPercent, setProgressPercent] = useState<number | null>(null)
  const [fallbackNotice, setFallbackNotice] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view

  const invalidatePendingChecks = useCallback(() => {
    checkTokenRef.current += 1
    checkingRef.current = false
  }, [])

  const cancelOwnSession = useCallback((dispose = false) => {
    const current = sessionRef.current
    if (current === null) return
    sessionRef.current = null
    try {
      current.cancel()
    } catch {
      // Best effort.
    }
    if (dispose) current.dispose()
  }, [])

  const resetTransient = useCallback(() => {
    setElapsedMs(0)
    setEnginePhase(null)
    setProgressPercent(null)
    setFallbackNotice(false)
  }, [])

  const startRecording = useCallback(() => {
    if (
      controller === null
      || !mountedRef.current
      || !visibleRef.current
      || disabledRef.current
      || !getVoicePreferencesSnapshot().enabled
    ) return
    const stale = sessionRef.current
    if (stale !== null) {
      sessionRef.current = null
      stale.dispose()
    }
    const scope = scopeKeyRef.current
    const active = (): boolean => mountedRef.current && scopeKeyRef.current === scope
    const prefs = getVoicePreferencesSnapshot()
    setDownloadError(null)
    setFallbackNotice(false)
    setEnginePhase(null)
    setProgressPercent(null)
    let session: VoiceSession
    try {
      session = controller.startVoice('composer', {
        deviceId: prefs.deviceId,
        language: prefs.language,
        callbacks: {
          onPhase: (phase) => {
            if (!active()) return
            switch (phase) {
              case 'requesting':
                setElapsedMs(0)
                setView({ kind: 'recording', startedAt: null })
                break
              case 'recording':
                setView({ kind: 'recording', startedAt: Date.now() })
                break
              case 'transcribing':
                setEnginePhase(null)
                setProgressPercent(null)
                setView({ kind: 'transcribing' })
                break
              case 'done':
                sessionRef.current = null
                resetTransient()
                setView({ kind: 'idle' })
                break
              case 'cancelled':
                sessionRef.current = null
                resetTransient()
                setView({ kind: 'idle' })
                break
              default:
                break
            }
          },
          onFallback: () => {
            if (active()) setFallbackNotice(true)
          },
          onEnginePhase: (phase) => {
            if (active()) setEnginePhase(phase)
          },
          onProgress: (progress) => {
            if (!active()) return
            if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
              setProgressPercent(Math.max(0, Math.min(100, Math.round(progress.percent))))
            }
          },
          onResult: (result) => {
            if (!active() || !visibleRef.current) return
            const text = result.text.trim()
            if (text === '') {
              const error = new VoiceError('no-speech', 'No speech was detected.')
              sessionRef.current?.dispose()
              sessionRef.current = null
              setView({ kind: 'error', error, canRetrySession: false })
              return
            }
            const inserted = insertRef.current(text)
            if (!inserted) {
              const error = new VoiceError('insert-failed', 'The transcript could not be inserted.')
              sessionRef.current?.dispose()
              sessionRef.current = null
              setView({ kind: 'error', error, canRetrySession: false })
              return
            }
            sessionRef.current = null
            resetTransient()
            setView({ kind: 'idle' })
          },
          onError: (error) => {
            if (!active()) return
            resetTransient()
            setView({
              kind: 'error',
              error,
              canRetrySession: sessionRef.current?.canRetry() ?? false,
            })
          },
        },
      })
    } catch (cause) {
      const error = cause instanceof VoiceError
        ? cause
        : new VoiceError('unknown', cause instanceof Error ? cause.message : String(cause))
      resetTransient()
      setView({ kind: 'error', error, canRetrySession: false })
      return
    }
    sessionRef.current = session
  }, [controller, resetTransient])

  const beginVoice = useCallback(() => {
    if (
      controller === null
      || disabled
      || !visible
      || !preferences.enabled
      || !mountedRef.current
      || checkingRef.current
    ) return
    const current = viewRef.current
    if (current.kind === 'recording') {
      sessionRef.current?.stop()
      return
    }
    if (current.kind === 'transcribing') return
    if (current.kind === 'error') {
      sessionRef.current?.dispose()
      sessionRef.current = null
      setView({ kind: 'idle' })
    }
    const token = checkTokenRef.current + 1
    checkTokenRef.current = token
    checkingRef.current = true
    const scope = scopeKeyRef.current
    const alive = (): boolean => (
      mountedRef.current
      && token === checkTokenRef.current
      && controllerRef.current === controller
      && visibleRef.current
      && !disabledRef.current
      && enabledRef.current
      && scopeKeyRef.current === scope
    )
    void controller.refreshModelStatus().then((status) => {
      if (token !== checkTokenRef.current) return
      checkingRef.current = false
      if (!alive()) return
      if (status !== null && status.phase === 'ready') {
        startRecording()
      } else {
        setView({ kind: 'model' })
      }
    }, () => {
      if (token !== checkTokenRef.current) return
      checkingRef.current = false
      if (!alive()) return
      setView({ kind: 'model' })
    })
  }, [controller, disabled, preferences.enabled, startRecording, visible])

  const toggleMic = useCallback(() => {
    if (viewRef.current.kind === 'recording') {
      sessionRef.current?.stop()
      return
    }
    if (viewRef.current.kind === 'transcribing') return
    if (viewRef.current.kind === 'model' || viewRef.current.kind === 'model-ready') {
      if (
        modelStatus?.phase === 'ready'
        && mountedRef.current
        && visibleRef.current
        && !disabledRef.current
        && getVoicePreferencesSnapshot().enabled
      ) {
        startRecording()
      }
      return
    }
    beginVoice()
  }, [beginVoice, modelStatus, startRecording])

  const cancel = useCallback(() => {
    invalidatePendingChecks()
    cancelOwnSession()
    resetTransient()
    setView({ kind: 'idle' })
  }, [cancelOwnSession, invalidatePendingChecks, resetTransient])

  const retry = useCallback(() => {
    if (
      !mountedRef.current
      || !visibleRef.current
      || disabledRef.current
      || !getVoicePreferencesSnapshot().enabled
    ) return
    const current = sessionRef.current
    if (viewRef.current.kind === 'error' && current !== null && current.canRetry()) {
      current.retry()
      return
    }
    current?.dispose()
    sessionRef.current = null
    setView({ kind: 'idle' })
    beginVoice()
  }, [beginVoice])

  const closeError = useCallback(() => {
    sessionRef.current?.dispose()
    sessionRef.current = null
    resetTransient()
    setView({ kind: 'idle' })
  }, [resetTransient])

  const closeModelPrompt = useCallback(() => {
    setView({ kind: 'idle' })
  }, [])

  const downloadModel = useCallback(() => {
    if (controller === null) return
    setDownloadError(null)
    void controller.downloadModel().catch((cause: unknown) => {
      if (mountedRef.current) {
        setDownloadError(cause instanceof Error ? cause.message : String(cause))
      }
    })
  }, [controller])

  const cancelDownload = useCallback(() => {
    if (controller === null) return
    setDownloadError(null)
    void controller.cancelDownload()
  }, [controller])

  const openSettings = useCallback(() => {
    closeError()
    controller?.openSettings()
  }, [closeError, controller])

  // Download completion does not auto-record; it only updates the inline notice.
  useEffect(() => {
    if (view.kind === 'model' && modelStatus?.phase === 'ready') {
      setView({ kind: 'model-ready' })
    } else if (view.kind === 'model-ready' && modelStatus !== null && modelStatus.phase !== 'ready') {
      setView({ kind: 'model' })
    }
  }, [modelStatus, view.kind])

  // Recorder timer.
  useEffect(() => {
    if (view.kind !== 'recording' || view.startedAt === null) return
    const startedAt = view.startedAt
    setElapsedMs(Math.max(0, Date.now() - startedAt))
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAt))
    }, 250)
    return () => window.clearInterval(timer)
  }, [view])

  // Escape cancels an in-flight recording or transcription.
  useEffect(() => {
    if (view.kind !== 'recording' && view.kind !== 'transcribing') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelOwnSession()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [cancelOwnSession, view.kind])

  // Hidden tabs / switching session or room cancels and releases the microphone.
  useEffect(() => {
    if (visible) return
    invalidatePendingChecks()
    cancelOwnSession()
    resetTransient()
    setView({ kind: 'idle' })
  }, [cancelOwnSession, invalidatePendingChecks, resetTransient, visible])

  useEffect(() => {
    if (!disabled) return
    invalidatePendingChecks()
  }, [disabled, invalidatePendingChecks])

  useEffect(() => {
    if (lastScopeRef.current === scopeKey) return
    lastScopeRef.current = scopeKey
    invalidatePendingChecks()
    cancelOwnSession()
    resetTransient()
    setDownloadError(null)
    setView({ kind: 'idle' })
  }, [cancelOwnSession, invalidatePendingChecks, resetTransient, scopeKey])

  // Layout cleanup runs at the unmount/scope commit so no pending model check
  // can start capture after the surface disappears.
  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      invalidatePendingChecks()
    }
  }, [invalidatePendingChecks])

  // Unmount cleanup releases every track and AudioContext immediately.
  useLayoutEffect(() => () => {
    const current = sessionRef.current
    sessionRef.current = null
    if (current !== null) {
      current.cancel()
      current.dispose()
    }
  }, [invalidatePendingChecks, scopeKey])

  useEffect(() => {
    if (preferences.enabled) return
    invalidatePendingChecks()
    cancelOwnSession()
    resetTransient()
    setView({ kind: 'idle' })
  }, [cancelOwnSession, invalidatePendingChecks, preferences.enabled, resetTransient])

  const recording = view.kind === 'recording'
  const transcribing = view.kind === 'transcribing'
  const busy = recording || transcribing
  const otherOwner = activeOwner !== null && activeOwner !== 'composer'
  const anotherComposerBusy = activeOwner === 'composer' && !recording && !transcribing
  const micDisabled = disabled || transcribing || otherOwner || anotherComposerBusy || controller === null
  const downloading = modelStatus?.phase === 'downloading'

  return useMemo<ComposerVoiceController>(() => ({
    visible: controller !== null && preferences.enabled,
    view,
    modelStatus,
    elapsedMs,
    enginePhase,
    progressPercent,
    fallbackNotice,
    busy,
    micDisabled,
    downloading,
    downloadError,
    toggleMic,
    cancel,
    retry,
    closeError,
    closeModelPrompt,
    downloadModel,
    cancelDownload,
    openSettings,
  }), [
    busy,
    cancel,
    cancelDownload,
    closeError,
    closeModelPrompt,
    controller,
    downloadError,
    downloading,
    downloadModel,
    elapsedMs,
    enginePhase,
    fallbackNotice,
    micDisabled,
    modelStatus,
    openSettings,
    preferences.enabled,
    progressPercent,
    retry,
    toggleMic,
    view,
  ])
}

export function isDeviceErrorCode(code: VoiceErrorCode): boolean {
  return code === 'permission-denied'
    || code === 'no-device'
    || code === 'device-busy'
    || code === 'no-speech'
    || code === 'unsupported'
}
