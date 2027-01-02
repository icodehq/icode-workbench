import { Button, IconButton } from '@shared/ui'
import { Mic } from '@shared/ui/icons'
import { voiceErrorMessageKey } from '@shared/voice/controller'
import { formatVoiceBytes, formatVoiceTimer } from '@shared/voice/format'
import type { ComposerVoiceController } from '@shared/voice/useComposerVoice'
import type { SessionTranslate } from '@shared/session/session-status'

export interface ChatComposerVoiceProps {
  voice: ComposerVoiceController
  translate: SessionTranslate
}

function ProgressRing({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent))
  const radius = 10
  const circumference = 2 * Math.PI * radius
  return (
    <span className="chat-voice-ring" aria-hidden="true">
      <Mic className="size-4" />
      <svg className="chat-voice-ring-svg" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={radius} className="chat-voice-ring-track" />
        <circle
          cx="12"
          cy="12"
          r={radius}
          className="chat-voice-ring-fill"
          strokeDasharray={String(circumference)}
          strokeDashoffset={String(circumference * (1 - clamped / 100))}
        />
      </svg>
    </span>
  )
}

/** 32px microphone action in the composer toolbar, left of Send. */
export function ChatComposerVoiceButton({ voice, translate }: ChatComposerVoiceProps) {
  if (!voice.visible) return null
  const recording = voice.view.kind === 'recording'
  const transcribing = voice.view.kind === 'transcribing'
  const percent = voice.modelStatus?.percent ?? 0
  const downloading = voice.downloading && !recording && !transcribing
  const label = recording
    ? translate('Stop recording')
    : downloading
      ? translate('Downloading model {percent}%', { percent: Math.round(percent) })
      : translate('Voice input')
  return (
    <IconButton
      label={label}
      size="round"
      variant="ghost"
      tone={recording ? 'danger' : 'neutral'}
      className={`chat-composer-voice-button${recording ? ' is-recording' : ''}`}
      icon={downloading ? <ProgressRing percent={percent} /> : <Mic className="size-4" />}
      aria-pressed={recording}
      aria-busy={downloading || transcribing}
      disabled={voice.micDisabled}
      data-composer-voice-button=""
      onMouseDown={(event) => event.preventDefault()}
      onClick={voice.toggleMic}
    />
  )
}

const MODEL_PROMPT_ACTION = 'Download and enable'

/** Inline voice status inside the composer card (no popovers or overlays). */
export function ChatComposerVoiceBar({ voice, translate }: ChatComposerVoiceProps) {
  if (!voice.visible) return null
  const { view, modelStatus } = voice

  if (view.kind === 'model' || view.kind === 'model-ready') {
    const ready = view.kind === 'model-ready' || modelStatus?.phase === 'ready'
    if (ready) {
      return (
        <div className="chat-voice-bar chat-voice-ready" role="status" aria-live="polite">
          <span className="chat-voice-text">{translate('Model ready. Tap the microphone to record.')}</span>
          <span className="chat-voice-actions">
            <Button size="xs" variant="ghost" onClick={voice.closeModelPrompt}>
              {translate('Close')}
            </Button>
          </span>
        </div>
      )
    }
    const phase = modelStatus?.phase ?? 'not-downloaded'
    if (phase === 'downloading') {
      const percent = Math.max(0, Math.min(100, Math.round(modelStatus?.percent ?? 0)))
      return (
        <div className="chat-voice-bar chat-voice-model" role="status" aria-live="polite">
          <div className="chat-voice-model-row">
            <span className="chat-voice-text">
              {translate('Downloading model… {percent}%', { percent })}
            </span>
            <span className="chat-voice-actions">
              <Button size="xs" variant="ghost" onClick={voice.cancelDownload}>
                {translate('Cancel download')}
              </Button>
              <Button size="xs" variant="ghost" onClick={voice.closeModelPrompt}>
                {translate('Close')}
              </Button>
            </span>
          </div>
          <div
            className="chat-voice-progress"
            role="progressbar"
            aria-label={translate('Model download')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="chat-voice-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      )
    }
    if (phase === 'error' || voice.downloadError !== null) {
      return (
        <div className="chat-voice-bar chat-voice-error" role="alert">
          <span className="chat-voice-text">{translate('Voice model download failed.')}</span>
          <span className="chat-voice-actions">
            <Button size="xs" variant="ghost" onClick={voice.downloadModel}>
              {translate('Retry')}
            </Button>
            <Button size="xs" variant="ghost" onClick={voice.closeModelPrompt}>
              {translate('Close')}
            </Button>
          </span>
        </div>
      )
    }
    const size = formatVoiceBytes(modelStatus?.totalBytes ?? 0)
    return (
      <div className="chat-voice-bar chat-voice-model" role="status">
        <div className="chat-voice-model-row">
          <span className="chat-voice-text">
            {phase === 'update-required'
              ? translate('Update required')
              : translate('Voice model ({size}) is needed for local recognition.', { size })}
          </span>
          <span className="chat-voice-actions">
            <Button size="xs" variant="secondary" onClick={voice.downloadModel}>
              {translate(MODEL_PROMPT_ACTION)}
            </Button>
            <Button size="xs" variant="ghost" onClick={voice.closeModelPrompt}>
              {translate('Cancel')}
            </Button>
          </span>
        </div>
        <span className="chat-voice-privacy">
          {translate('Local only · audio is never uploaded or saved.')}
        </span>
      </div>
    )
  }

  if (view.kind === 'recording') {
    return (
      <div className="chat-voice-bar chat-voice-recording" role="status" aria-live="polite">
        <span className="chat-voice-dot animate-pulse" aria-hidden="true" />
        <span className="chat-voice-time">{formatVoiceTimer(voice.elapsedMs)}</span>
        <span className="chat-voice-text">
          {view.startedAt === null ? translate('Starting microphone…') : translate('Recording…')}
        </span>
        {voice.fallbackNotice ? (
          <span className="chat-voice-detail">{translate('Using the system default microphone.')}</span>
        ) : null}
        <span className="chat-voice-actions">
          <Button size="xs" variant="ghost" onClick={voice.cancel}>
            {translate('Cancel')}
          </Button>
        </span>
      </div>
    )
  }

  if (view.kind === 'transcribing') {
    return (
      <div className="chat-voice-bar chat-voice-transcribing" role="status" aria-live="polite">
        <span className="chat-voice-spinner animate-spin" aria-hidden="true" />
        <span className="chat-voice-text">{translate('Transcribing…')}</span>
        {voice.enginePhase === 'loading' ? (
          <span className="chat-voice-detail">
            {voice.progressPercent !== null
              ? translate('Loading model… {percent}%', { percent: voice.progressPercent })
              : translate('Loading model…')}
          </span>
        ) : voice.enginePhase === 'detecting' ? (
          <span className="chat-voice-detail">{translate('Detecting language…')}</span>
        ) : null}
        <span className="chat-voice-actions">
          <Button size="xs" variant="ghost" onClick={voice.cancel}>
            {translate('Cancel')}
          </Button>
        </span>
      </div>
    )
  }

  if (view.kind === 'error') {
    const message = translate(voiceErrorMessageKey(view.error.code))
    return (
      <div className="chat-voice-bar chat-voice-error" role="alert">
        <span className="chat-voice-text">{message}</span>
        <span className="chat-voice-actions">
          <Button size="xs" variant="secondary" onClick={voice.retry}>
            {translate('Retry')}
          </Button>
          <Button size="xs" variant="link" onClick={voice.openSettings}>
            {translate('Change input device in Settings')}
          </Button>
          <Button size="xs" variant="ghost" onClick={voice.closeError}>
            {translate('Close')}
          </Button>
        </span>
      </div>
    )
  }

  if (voice.fallbackNotice) {
    return (
      <div className="chat-voice-bar" role="status">
        <span className="chat-voice-text">{translate('Using the system default microphone.')}</span>
      </div>
    )
  }
  return null
}
