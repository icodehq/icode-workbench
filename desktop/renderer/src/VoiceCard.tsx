import { useEffect, useRef, useState } from 'react'
import {
  useAudioInputDevices,
  useVoiceActiveOwner,
  useVoiceController,
  useVoiceModelStatus,
} from '@shared/voice/context'
import { voiceErrorMessageKey } from '@shared/voice/controller'
import { resolveDeviceSelection, voiceDeviceLabel } from '@shared/voice/devices'
import {
  formatVoiceBytes,
  formatVoiceRealTime,
  formatVoiceSeconds,
  formatVoiceTimer,
} from '@shared/voice/format'
import { updateVoicePreferences, useVoicePreferences } from '@shared/voice/preferences'
import {
  VoiceError,
  type VoiceEnginePhase,
  type VoiceLanguage,
  type VoiceMeterSession,
  type VoiceResult,
  type VoiceSession,
} from '@shared/voice/types'
import { Button, Checkbox, Select } from './components/ui'
import { Card } from './components/SettingsPrimitives'
import { useT } from './i18n'

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: VoiceLanguage; labelKey: string }> = [
  { value: 'auto', labelKey: 'Auto' },
  { value: 'zh', labelKey: 'Chinese' },
  { value: 'en', labelKey: 'English' },
]

type DeviceTestState = 'idle' | 'requesting' | 'listening'

interface DeviceNotice {
  tone: 'error' | 'warning' | 'success'
  key: string
}

type ModelTestPhase = 'idle' | 'recording' | 'transcribing' | 'result' | 'error'

interface ModelTestState {
  phase: ModelTestPhase
  startedAt: number | null
  result: VoiceResult | null
  error: VoiceError | null
  canRetrySession: boolean
}

function toVoiceError(error: unknown): VoiceError {
  if (error instanceof VoiceError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new VoiceError('unknown', message || 'Voice input failed.', { cause: error })
}

function noticeClass(tone: DeviceNotice['tone']): string {
  if (tone === 'error') return 'text-danger'
  if (tone === 'warning') return 'text-warning'
  return 'text-success'
}

/**
 * Settings → Voice input: local device selection, device test, recognition
 * language, on-demand model download and transcript test. Audio is processed
 * in memory only; the card never touches chat drafts.
 */
export function VoiceCard() {
  const t = useT()
  const controller = useVoiceController()
  const modelStatus = useVoiceModelStatus()
  const activeOwner = useVoiceActiveOwner()
  const preferences = useVoicePreferences()
  const { devices, loaded: devicesLoaded, refresh: refreshDevices } = useAudioInputDevices(controller)

  const [deviceState, setDeviceState] = useState<DeviceTestState>('idle')
  const [level, setLevel] = useState(0)
  const [deviceNotice, setDeviceNotice] = useState<DeviceNotice | null>(null)
  const [modelActionError, setModelActionError] = useState<string | null>(null)

  const [modelTest, setModelTest] = useState<ModelTestState>({
    phase: 'idle',
    startedAt: null,
    result: null,
    error: null,
    canRetrySession: false,
  })
  const [elapsedMs, setElapsedMs] = useState(0)
  const [enginePhase, setEnginePhase] = useState<VoiceEnginePhase | null>(null)
  const [progressPercent, setProgressPercent] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)

  const meterRef = useRef<VoiceMeterSession | null>(null)
  const deviceTestTokenRef = useRef(0)
  const modelSessionRef = useRef<VoiceSession | null>(null)
  const aliveRef = useRef(true)

  // Fall back to the system default when the saved device disappears.
  useEffect(() => {
    if (!devicesLoaded || preferences.deviceId === '') return
    const resolved = resolveDeviceSelection(devices, preferences.deviceId)
    if (resolved.fellBack) {
      updateVoicePreferences({ deviceId: '', deviceLabel: '' })
      setDeviceNotice({
        tone: 'warning',
        key: 'The selected microphone is unavailable. Switched to System default.',
      })
    }
  }, [devices, devicesLoaded, preferences.deviceId])

  // Release the microphone and cancel any test as soon as this page unmounts.
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      deviceTestTokenRef.current += 1
      meterRef.current?.cancel()
      meterRef.current = null
      const session = modelSessionRef.current
      modelSessionRef.current = null
      if (session !== null) {
        session.cancel()
        session.dispose()
      }
    }
  }, [])

  // Turning voice input off also stops tests and releases audio resources.
  useEffect(() => {
    if (preferences.enabled) return
    deviceTestTokenRef.current += 1
    meterRef.current?.cancel()
    meterRef.current = null
    setDeviceState('idle')
    setLevel(0)
    setDeviceNotice(null)
    const session = modelSessionRef.current
    modelSessionRef.current = null
    if (session !== null) {
      session.cancel()
      session.dispose()
    }
    setModelTest({ phase: 'idle', startedAt: null, result: null, error: null, canRetrySession: false })
    setElapsedMs(0)
    setEnginePhase(null)
    setProgressPercent(null)
  }, [preferences.enabled])

  // Recording timer for the model test.
  useEffect(() => {
    if (modelTest.phase !== 'recording' || modelTest.startedAt === null) return
    const startedAt = modelTest.startedAt
    setElapsedMs(Math.max(0, Date.now() - startedAt))
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAt))
    }, 250)
    return () => window.clearInterval(timer)
  }, [modelTest.phase, modelTest.startedAt])

  if (controller === null) return null

  const selectedValue = devices.some((device) => device.deviceId === preferences.deviceId)
    ? preferences.deviceId
    : ''

  const otherOwnerForDevice = activeOwner !== null && activeOwner !== 'settings-device'
  const otherOwnerForModel = activeOwner !== null && activeOwner !== 'settings-model'
  const otherVoiceSurface = activeOwner === 'composer'

  const startDeviceTest = (): void => {
    if (!preferences.enabled) return
    if (deviceState === 'listening' || deviceState === 'requesting') {
      meterRef.current?.stop()
      return
    }
    deviceTestTokenRef.current += 1
    const token = deviceTestTokenRef.current
    setDeviceNotice(null)
    setLevel(0)
    setDeviceState('requesting')
    let session: VoiceMeterSession
    try {
      session = controller.startMeter('settings-device', {
        deviceId: selectedValue,
        onLevel: (value) => {
          if (aliveRef.current && token === deviceTestTokenRef.current) setLevel(value)
        },
      })
    } catch (error) {
      setDeviceState('idle')
      setDeviceNotice({
        tone: 'error',
        key: voiceErrorMessageKey(error instanceof VoiceError ? error.code : 'unknown'),
      })
      return
    }
    meterRef.current = session
    setDeviceState('listening')
    session.result.then((result) => {
      if (!aliveRef.current || token !== deviceTestTokenRef.current) return
      meterRef.current = null
      setDeviceState('idle')
      setLevel(0)
      void refreshDevices()
      if (result.fellBack) {
        updateVoicePreferences({ deviceId: '', deviceLabel: '' })
        setDeviceNotice({
          tone: 'warning',
          key: 'Selected microphone was unavailable. Switched to System default.',
        })
        return
      }
      if (!result.hadSound) {
        setDeviceNotice({
          tone: 'error',
          key: 'No sound was detected. Check the selected microphone and try again.',
        })
        return
      }
      setDeviceNotice({ tone: 'success', key: 'Microphone is working.' })
    }, (error: unknown) => {
      if (!aliveRef.current || token !== deviceTestTokenRef.current) return
      meterRef.current = null
      setDeviceState('idle')
      setLevel(0)
      if (error instanceof VoiceError && error.code === 'cancelled') return
      setDeviceNotice({
        tone: 'error',
        key: voiceErrorMessageKey(error instanceof VoiceError ? error.code : 'unknown'),
      })
    })
  }

  const startModelTest = (): void => {
    if (!preferences.enabled || modelStatus?.phase !== 'ready') return
    modelSessionRef.current?.dispose()
    modelSessionRef.current = null
    setCopied(false)
    setElapsedMs(0)
    setEnginePhase(null)
    setProgressPercent(null)
    setModelTest({ phase: 'recording', startedAt: null, result: null, error: null, canRetrySession: false })
    let session: VoiceSession
    try {
      session = controller.startVoice('settings-model', {
        deviceId: selectedValue,
        language: preferences.language,
        callbacks: {
          onPhase: (phase) => {
            switch (phase) {
              case 'requesting':
                setModelTest((current) => ({ ...current, phase: 'recording', startedAt: null }))
                break
              case 'recording':
                setModelTest((current) => ({ ...current, phase: 'recording', startedAt: Date.now() }))
                void refreshDevices()
                break
              case 'transcribing':
                setEnginePhase(null)
                setProgressPercent(null)
                setModelTest((current) => ({ ...current, phase: 'transcribing', error: null }))
                break
              case 'done':
                modelSessionRef.current = null
                break
              case 'cancelled':
                modelSessionRef.current = null
                setElapsedMs(0)
                setEnginePhase(null)
                setProgressPercent(null)
                setModelTest({ phase: 'idle', startedAt: null, result: null, error: null, canRetrySession: false })
                break
              default:
                break
            }
          },
          onFallback: () => {
            updateVoicePreferences({ deviceId: '', deviceLabel: '' })
            setDeviceNotice({
              tone: 'warning',
              key: 'Selected microphone was unavailable. Switched to System default.',
            })
          },
          onEnginePhase: (phase) => setEnginePhase(phase),
          onProgress: (progress) => {
            if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
              setProgressPercent(Math.max(0, Math.min(100, Math.round(progress.percent))))
            }
          },
          onResult: (result) => {
            modelSessionRef.current = null
            setElapsedMs(0)
            setEnginePhase(null)
            setProgressPercent(null)
            const text = result.text.trim()
            if (text === '') {
              setModelTest({
                phase: 'error',
                startedAt: null,
                result: null,
                error: new VoiceError('no-speech', 'No speech was detected.'),
                canRetrySession: false,
              })
              return
            }
            setModelTest({
              phase: 'result',
              startedAt: null,
              result: { ...result, text },
              error: null,
              canRetrySession: false,
            })
          },
          onError: (error) => {
            setElapsedMs(0)
            setEnginePhase(null)
            setProgressPercent(null)
            setModelTest({
              phase: 'error',
              startedAt: null,
              result: null,
              error,
              canRetrySession: modelSessionRef.current?.canRetry() ?? false,
            })
          },
        },
      })
    } catch (error) {
      setModelTest({
        phase: 'error',
        startedAt: null,
        result: null,
        error: toVoiceError(error),
        canRetrySession: false,
      })
      return
    }
    modelSessionRef.current = session
  }

  const stopOrStartModelTest = (): void => {
    if (modelTest.phase === 'recording') {
      modelSessionRef.current?.stop()
      return
    }
    if (modelTest.phase === 'transcribing') return
    startModelTest()
  }

  const cancelModelTest = (): void => {
    modelSessionRef.current?.cancel()
  }

  const retryModelTest = (): void => {
    const current = modelSessionRef.current
    if (current !== null && current.canRetry()) {
      current.retry()
      return
    }
    startModelTest()
  }

  const copyTranscript = (text: string): void => {
    void (async () => {
      try {
        const result = await window.icodeShell?.clipboard?.writeText(text)
        if (result === true) {
          setCopied(true)
          return
        }
      } catch {
        // Fall through to the web clipboard.
      }
      try {
        await navigator.clipboard?.writeText(text)
        setCopied(true)
      } catch {
        // Clipboard unavailable; the transcript remains selectable.
      }
    })()
  }

  const downloadModel = (): void => {
    setModelActionError(null)
    void controller.downloadModel().catch((error: unknown) => {
      setModelActionError(error instanceof Error ? error.message : String(error))
    })
  }

  const cancelDownload = (): void => {
    setModelActionError(null)
    void controller.cancelDownload()
  }

  const removeModel = (): void => {
    setModelActionError(null)
    void controller.removeModel().catch((error: unknown) => {
      setModelActionError(error instanceof Error ? error.message : String(error))
    })
  }

  const phase = modelStatus?.phase ?? null
  const downloading = phase === 'downloading'
  const ready = phase === 'ready'
  const totalBytes = modelStatus?.totalBytes ?? 0
  const percent = Math.max(0, Math.min(100, Math.round(modelStatus?.percent ?? 0)))
  const modelActionDisabled = activeOwner !== null
  const deviceTesting = deviceState === 'listening' || deviceState === 'requesting'
  const deviceTestDisabled = !preferences.enabled || (otherOwnerForDevice && !deviceTesting)
  const modelTestRecording = modelTest.phase === 'recording'
  const modelTestDisabled = modelTestRecording
    ? !preferences.enabled
    : !preferences.enabled || !ready || otherOwnerForModel || modelTest.phase === 'transcribing'

  let modelStatusText: string
  if (modelStatus === null) {
    modelStatusText = t('Loading…')
  } else if (phase === 'downloading') {
    modelStatusText = t('Downloading {percent}%', { percent })
  } else if (phase === 'ready') {
    modelStatusText = t('Ready ({size})', { size: formatVoiceBytes(modelStatus.bytes ?? totalBytes) })
  } else if (phase === 'update-required') {
    modelStatusText = t('Update required')
  } else if (phase === 'error') {
    modelStatusText = t('Download failed')
  } else {
    modelStatusText = t('Not downloaded (about {size})', { size: formatVoiceBytes(totalBytes) })
  }

  let testHint: string | null = null
  if (!preferences.enabled) {
    testHint = t('Enable voice input to run tests.')
  } else if (modelStatus === null) {
    testHint = t('Loading…')
  } else if (phase === 'downloading') {
    testHint = t('Downloading model… {percent}%', { percent })
  } else if (!ready) {
    testHint = t('Download the model first to test recognition.')
  }

  return (
    <Card
      title={t('Voice input')}
      description={t('Local speech recognition in chat composers. Audio is processed on this computer and is never uploaded or saved.')}
    >
      <div className="space-y-3">
        <div>
          <Checkbox
            checked={preferences.enabled}
            onChange={(event) => updateVoicePreferences({ enabled: event.target.checked })}
          >
            {t('Enable voice input')}
          </Checkbox>
          <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
            {t('Show the microphone button in chat composers.')}
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-[11.5px] text-muted">{t('Input device')}</span>
            <div className="w-[260px] max-w-full shrink-0">
              <Select
                size="small"
                value={selectedValue}
                aria-label={t('Input device')}
                onChange={(event) => {
                  const deviceId = event.target.value
                  const device = devices.find((entry) => entry.deviceId === deviceId)
                  setDeviceNotice(null)
                  updateVoicePreferences({
                    deviceId,
                    deviceLabel: device?.label ?? '',
                  })
                }}
              >
                <option value="">{t('System default')}</option>
                {devices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {voiceDeviceLabel(device, t)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={deviceTestDisabled}
              onClick={startDeviceTest}
            >
              {deviceTesting ? t('Stop test') : t('Test input device')}
            </Button>
            {deviceTesting ? (
              <>
                <div
                  className="min-w-[120px] flex-1"
                  role="progressbar"
                  aria-label={t('Input level')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(level * 100)}
                >
                  <div className="h-2 w-full overflow-hidden rounded-full bg-line/60">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-100"
                      style={{ width: `${Math.max(0, Math.min(100, Math.round(level * 100)))}%` }}
                    />
                  </div>
                </div>
                <span className="text-[10.5px] text-muted">{t('Listening…')}</span>
              </>
            ) : null}
          </div>
          {deviceNotice !== null ? (
            <p
              role={deviceNotice.tone === 'error' ? 'alert' : 'status'}
              className={`text-[10.5px] leading-relaxed ${noticeClass(deviceNotice.tone)}`}
            >
              {t(deviceNotice.key)}
            </p>
          ) : null}
          {otherVoiceSurface ? (
            <p className="text-[10.5px] text-muted">{t('Another voice session is already running.')}</p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="shrink-0 text-[11.5px] text-muted">{t('Recognition language')}</span>
          <div className="w-[260px] max-w-full shrink-0">
            <Select
              size="small"
              value={preferences.language}
              aria-label={t('Recognition language')}
              onChange={(event) => {
                updateVoicePreferences({ language: event.target.value as VoiceLanguage })
              }}
            >
              {LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.labelKey)}</option>
              ))}
            </Select>
          </div>
        </div>

        <div className="space-y-2 border-t border-line/50 pt-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11.5px] text-ink">{t('Voice model')}</div>
              <div className="text-[10.5px] leading-relaxed text-muted">
                {t('Whisper Base multilingual · local and offline after download')}
              </div>
            </div>
            <span className="shrink-0 text-[11.5px] text-ink">{modelStatusText}</span>
          </div>
          {downloading ? (
            <div
              className="h-1.5 overflow-hidden rounded-full bg-line/60"
              role="progressbar"
              aria-label={t('Model download')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {downloading ? (
              <Button size="sm" variant="ghost" onClick={cancelDownload}>
                {t('Cancel')}
              </Button>
            ) : null}
            {phase === 'not-downloaded' || modelStatus === null ? (
              <Button
                size="sm"
                variant="primary"
                disabled={modelActionDisabled || modelStatus === null}
                onClick={downloadModel}
              >
                {t('Download model')}
              </Button>
            ) : null}
            {phase === 'update-required' ? (
              <Button
                size="sm"
                variant="primary"
                disabled={modelActionDisabled}
                onClick={downloadModel}
              >
                {t('Update model')}
              </Button>
            ) : null}
            {phase === 'error' ? (
              <Button
                size="sm"
                variant="primary"
                disabled={modelActionDisabled}
                onClick={downloadModel}
              >
                {t('Retry')}
              </Button>
            ) : null}
            {phase === 'ready' || phase === 'update-required' || phase === 'error' ? (
              <Button
                size="sm"
                variant="ghost"
                tone="danger"
                disabled={modelActionDisabled || downloading}
                onClick={removeModel}
              >
                {t('Delete model')}
              </Button>
            ) : null}
          </div>
          {phase === 'ready' ? (
            <p className="text-[10.5px] leading-relaxed text-muted">
              {t('Stored on this computer. Delete to free space.')}
            </p>
          ) : null}
          {phase === 'error' && modelStatus?.error ? (
            <p role="alert" className="break-words text-[10.5px] leading-relaxed text-danger">
              {modelStatus.error}
            </p>
          ) : null}
          {modelActionError !== null ? (
            <p role="alert" className="break-words text-[10.5px] leading-relaxed text-danger">
              {modelActionError}
            </p>
          ) : null}
        </div>

        <div className="space-y-2 border-t border-line/50 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={modelTest.phase === 'transcribing'}
              disabled={modelTestDisabled}
              onClick={stopOrStartModelTest}
            >
              {modelTestRecording ? t('Stop recording') : t('Test voice model')}
            </Button>
            {modelTest.phase === 'transcribing' ? (
              <Button size="sm" variant="ghost" onClick={cancelModelTest}>
                {t('Cancel')}
              </Button>
            ) : null}
            {modelTest.phase === 'result' ? (
              <Button size="sm" variant="ghost" onClick={startModelTest}>
                {t('Test again')}
              </Button>
            ) : null}
          </div>
          {testHint !== null ? (
            <p className="text-[10.5px] leading-relaxed text-muted">{testHint}</p>
          ) : null}
          {modelTest.phase === 'recording' ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2 text-[11px]"
              role="status"
              aria-live="polite"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-danger animate-pulse" aria-hidden="true" />
              <span className="font-mono text-ink">{formatVoiceTimer(elapsedMs)}</span>
              <span className="text-muted">
                {modelTest.startedAt === null ? t('Starting microphone…') : t('Recording…')}
              </span>
              <span className="ml-auto text-[10.5px] text-faint">{t('Up to 15 seconds')}</span>
            </div>
          ) : null}
          {modelTest.phase === 'transcribing' ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted" role="status" aria-live="polite">
              <span
                className="h-3 w-3 shrink-0 rounded-full border-2 border-line-strong border-t-ink animate-spin"
                aria-hidden="true"
              />
              <span>{t('Recognizing…')}</span>
              {enginePhase === 'loading' ? (
                <span className="text-[10.5px] text-faint">
                  {progressPercent !== null
                    ? t('Loading model… {percent}%', { percent: progressPercent })
                    : t('Loading model…')}
                </span>
              ) : enginePhase === 'detecting' ? (
                <span className="text-[10.5px] text-faint">{t('Detecting language…')}</span>
              ) : null}
            </div>
          ) : null}
          {modelTest.phase === 'result' && modelTest.result !== null ? (
            <div className="space-y-2 rounded-[7px] border border-line/60 bg-canvas/60 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10.5px] text-muted">{t('Transcript')}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10.5px] text-faint">
                    {`${formatVoiceSeconds(modelTest.result.durationMs)} · ${formatVoiceRealTime(modelTest.result.durationMs, modelTest.result.audioSeconds)}`}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => copyTranscript(modelTest.result?.text ?? '')}
                  >
                    {copied ? t('Copied') : t('Copy transcript')}
                  </Button>
                </div>
              </div>
              <div className="select-text whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink">
                {modelTest.result.text}
              </div>
              <p className="text-[10px] leading-relaxed text-faint">
                {t('Not inserted into any chat or draft.')}
              </p>
            </div>
          ) : null}
          {modelTest.phase === 'error' && modelTest.error !== null ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-[7px] border border-danger/40 bg-danger/5 px-2.5 py-2"
              role="alert"
            >
              <span className="min-w-0 flex-1 text-[10.5px] leading-relaxed text-danger">
                {t(voiceErrorMessageKey(modelTest.error.code))}
              </span>
              <Button size="sm" variant="ghost" onClick={retryModelTest}>
                {t('Retry')}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  )
}
