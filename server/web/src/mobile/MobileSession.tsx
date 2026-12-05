import { useEffect, useRef, useState } from 'react'
import {
  removeSession,
  renameSession,
  resumeSession,
  restartSession,
  stopSession,
} from '../api/sessions'
import { Alert, Button, Dialog } from '../components/ui'
import {
  ArrowUpIcon,
  ChevronLeftIcon,
  FilesIcon,
  MoreIcon,
} from '../components/workbench/icons'
import { attentionReason } from '../components/workbench/attention'
import {
  sessionActionAvailability,
  sessionPrimaryLabel,
} from '../components/workbench/tree-model'
import { TerminalPane } from '../components/workbench/terminal/TerminalPane'
import type { TerminalStatus } from '../components/workbench/terminal/terminal-controller'
import { useT } from '../i18n'
import type { Host } from '../types/host'
import type { Session, SessionState } from '../types/session'
import { MobileActionSheet, type MobileAction } from './MobileActionSheet'
import { MobileWorktreeSheet } from './MobileWorktreeSheet'
import type { DiffTarget, FileTarget } from './navigation'
import type { ReviewTab } from './review-model'
import { harnessLabel } from './session-summary'

interface MobileSessionProps {
  host: Host
  session: Session
  sheetTab: ReviewTab | null
  onBack: () => void
  onSessionState: (state: SessionState) => void
  onSessionChange: (session: Session) => void
  onSessionRemoved: () => void
  onOpenSheet: () => void
  onSheetTabChange: (tab: ReviewTab) => void
  onCloseSheet: () => void
  onOpenFile: (target: FileTarget) => void
  onOpenDiff: (target: DiffTarget) => void
}

type InputState = TerminalStatus['input']

const KEYS: Array<{ label: string; data: string }> = [
  { label: 'Esc', data: '\u001b' },
  { label: 'Tab', data: '\t' },
  { label: '⌃C', data: '\u0003' },
  { label: '↑', data: '\u001b[A' },
  { label: '↓', data: '\u001b[B' },
  { label: '←', data: '\u001b[D' },
  { label: '→', data: '\u001b[C' },
]

export function MobileSession({
  host,
  session,
  sheetTab,
  onBack,
  onSessionState,
  onSessionChange,
  onSessionRemoved,
  onOpenSheet,
  onSheetTabChange,
  onCloseSheet,
  onOpenFile,
  onOpenDiff,
}: MobileSessionProps) {
  const t = useT()
  const [inputState, setInputState] = useState<InputState>('none')
  const [liveState, setLiveState] = useState<SessionState>(session.state)
  const [attachKey, setAttachKey] = useState(0)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'resume' | 'restart' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [stopOpen, setStopOpen] = useState(false)
  const [stopBusy, setStopBusy] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const sendRef = useRef<((data: string) => boolean) | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setLiveState(session.state)
  }, [session.id, session.state])

  useEffect(() => {
    setInputState('none')
    sendRef.current = null
  }, [attachKey])

  const reason = attentionReason(session)
  const terminalState = liveState === 'exited' || liveState === 'failed' || liveState === 'unavailable'
  const canType = inputState === 'held' && liveState === 'live'
  const waiting = reason !== null
    && reason.tone === 'warning'
    && liveState === 'live'

  const dotClass = liveState === 'failed'
    ? 'bg-danger'
    : liveState === 'unavailable'
      ? 'bg-warning'
      : liveState === 'starting'
        ? 'bg-accent'
        : liveState === 'live'
          ? reason?.tone === 'warning' ? 'bg-warning' : 'bg-success'
          : 'bg-muted'

  const placeholder = inputState === 'denied'
    ? t('Another client has control.')
    : inputState !== 'held'
      ? t('Connecting…')
      : liveState === 'starting'
        ? t('Starting…')
        : waiting
          ? t('Reply to the agent…')
          : t('Message the agent…')

  function send(data: string): boolean {
    return sendRef.current?.(data) ?? false
  }

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const text = draft.trim()
    if (text === '' || !canType) return
    if (send(`${text}\r`)) {
      setDraft('')
      inputRef.current?.focus()
    }
  }

  async function relaunch(): Promise<void> {
    setBusy(session.resumeAvailable ? 'resume' : 'restart')
    setActionError(null)
    try {
      const result = session.resumeAvailable
        ? await resumeSession(host.id, session.id)
        : await restartSession(host.id, session.id)
      setLiveState(result.session.state)
      setAttachKey((key) => key + 1)
      onSessionChange(result.session)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('Unable to restart the session.'))
    } finally {
      setBusy(null)
    }
  }

  // The server refuses Remove while a process runs and Stop while it starts,
  // so offer only what can succeed, as the desktop menus do.
  const availability = sessionActionAvailability(
    { ...session, state: liveState },
    { isAdmin: false },
  )
  const actions: MobileAction[] = [
    { key: 'rename', label: t('Rename session') },
    ...(availability.stop ? [{ key: 'stop', label: t('Stop session') }] : []),
    ...(availability.remove
      ? [{ key: 'remove', label: t('Remove session'), danger: true }]
      : []),
  ]

  function selectAction(key: string): void {
    setMenuOpen(false)
    if (key === 'rename') {
      setRenameDraft(sessionPrimaryLabel(session))
      setRenameError(null)
      setRenameOpen(true)
      return
    }
    if (key === 'stop') {
      setStopError(null)
      setStopOpen(true)
      return
    }
    if (key === 'remove') {
      setRemoveError(null)
      setRemoveOpen(true)
    }
  }

  async function saveRename(): Promise<void> {
    const title = renameDraft.trim()
    if (title === '') {
      setRenameError(t('Enter a title.'))
      return
    }
    if (title === sessionPrimaryLabel(session)) {
      setRenameOpen(false)
      return
    }
    setRenameBusy(true)
    setRenameError(null)
    try {
      const result = await renameSession(host.id, session.id, title)
      onSessionChange(result.session)
      setRenameOpen(false)
    } catch (cause) {
      setRenameError(cause instanceof Error ? cause.message : t('Unable to rename the session.'))
    } finally {
      setRenameBusy(false)
    }
  }

  async function confirmStop(): Promise<void> {
    setStopBusy(true)
    setStopError(null)
    try {
      const result = await stopSession(host.id, session.id)
      onSessionChange(result.session)
      setStopOpen(false)
    } catch (cause) {
      setStopError(cause instanceof Error ? cause.message : t('Unable to stop the session.'))
    } finally {
      setStopBusy(false)
    }
  }

  async function confirmRemove(): Promise<void> {
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      await removeSession(host.id, session.id)
      setRemoveOpen(false)
      onSessionRemoved()
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : t('Unable to remove the session.'))
    } finally {
      setRemoveBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <header className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          aria-label={t('Back to sessions')}
          onClick={onBack}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink active:bg-panel-raised"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1 pr-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em]">
              {sessionPrimaryLabel(session)}
            </span>
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
          </div>
          <div className="truncate text-[11px] text-muted">
            {host.name} · {harnessLabel(session.harness)}
          </div>
        </div>
        <button
          type="button"
          aria-label={t('Files, changes and history')}
          onClick={onOpenSheet}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted active:bg-panel-raised"
        >
          <FilesIcon className="h-5 w-5" />
        </button>
        <button
          type="button"
          aria-label={t('Session actions')}
          onClick={() => setMenuOpen(true)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted active:bg-panel-raised"
        >
          <MoreIcon className="h-5 w-5" />
        </button>
      </header>

      {waiting && reason !== null ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-[12px] text-warning">
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 flex-1 font-medium">{reason.label}</span>
          <span className="shrink-0 text-[10.5px] text-warning/80">{t('Reply below to continue.')}</span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        <TerminalPane
          key={attachKey}
          hostId={host.id}
          sessionId={session.id}
          title={sessionPrimaryLabel(session)}
          visible
          autoFocus={false}
          onSessionState={(next) => {
            setLiveState(next)
            onSessionState(next)
          }}
          onInputReady={(next) => {
            sendRef.current = next
            if (next === null) setInputState('none')
          }}
          onInputStateChange={setInputState}
        />
      </div>

      {terminalState ? (
        <div className="shrink-0 border-t border-line bg-panel px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {actionError !== null ? (
            <div className="mb-2">
              <Alert type="error" showIcon message={actionError} closable onClose={() => setActionError(null)} />
            </div>
          ) : null}
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void relaunch()}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-accent text-[15px] font-semibold text-accent-ink transition-transform active:scale-[0.99] disabled:opacity-60"
          >
            {busy !== null
              ? t('Starting…')
              : session.resumeAvailable
                ? t('Resume session')
                : t('Restart session')}
          </button>
        </div>
      ) : (
        <>
          <div
            className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-line bg-panel px-3 py-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            aria-label={t('Terminal keys')}
          >
            {KEYS.map((key) => (
              <button
                key={key.label}
                type="button"
                disabled={!canType}
                onClick={() => {
                  if (!canType) return
                  send(key.data)
                  inputRef.current?.focus()
                }}
                className="flex h-10 min-w-11 shrink-0 items-center justify-center rounded-[10px] bg-panel-raised px-2.5 text-[12px] text-ink transition-transform active:scale-[0.96] disabled:opacity-40"
              >
                {key.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={submit}
            className="flex shrink-0 items-center gap-2 border-t border-line bg-panel px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2"
          >
            <input
              ref={inputRef}
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={placeholder}
              disabled={!canType}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="send"
              aria-label={t('Message the agent')}
              className="h-11 min-w-0 flex-1 rounded-full border border-line bg-canvas px-4 text-[16px] text-ink outline-none placeholder:text-muted/70 focus:border-accent/55 disabled:opacity-70"
            />
            <button
              type="submit"
              disabled={!canType || draft.trim() === ''}
              aria-label={t('Send')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink transition-transform active:scale-95 disabled:opacity-35"
            >
              <ArrowUpIcon className="h-5 w-5" />
            </button>
          </form>
        </>
      )}

      <MobileWorktreeSheet
        host={host}
        session={session}
        open={sheetTab !== null}
        tab={sheetTab}
        onTabChange={onSheetTabChange}
        onClose={onCloseSheet}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />

      <MobileActionSheet
        open={menuOpen}
        title={t('Session actions')}
        actions={actions}
        onSelect={selectAction}
        onClose={() => setMenuOpen(false)}
      />

      <Dialog
        open={renameOpen}
        title={t('Rename session')}
        className=""
        onClose={() => {
          if (!renameBusy) setRenameOpen(false)
        }}
        footer={(
          <>
            <Button type="text" disabled={renameBusy} onClick={() => setRenameOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button type="primary" loading={renameBusy} onClick={() => void saveRename()}>
              {t('Save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          {renameError !== null ? <Alert type="error" showIcon message={renameError} /> : null}
          <label htmlFor="m-session-title" className="block text-[11px] text-muted">
            {t('Title')}
          </label>
          <input
            id="m-session-title"
            type="text"
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void saveRename()
              }
            }}
            autoComplete="off"
            className="h-10 w-full rounded-md border border-line bg-canvas px-3 text-[16px] text-ink outline-none focus:border-accent/60"
          />
        </div>
      </Dialog>

      <Dialog
        open={stopOpen}
        title={t('Stop session')}
        description={t('Stop “{title}”?', { title: sessionPrimaryLabel(session) })}
        onClose={() => {
          if (!stopBusy) setStopOpen(false)
        }}
        footer={(
          <>
            <Button type="text" disabled={stopBusy} onClick={() => setStopOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button danger loading={stopBusy} onClick={() => void confirmStop()}>
              {t('Stop')}
            </Button>
          </>
        )}
      >
        {stopError !== null ? (
          <Alert type="error" showIcon message={stopError} />
        ) : (
          <p className="text-[12px] leading-relaxed text-muted">
            {t('The running agent is stopped. The worktree and files are kept.')}
          </p>
        )}
      </Dialog>

      <Dialog
        open={removeOpen}
        title={t('Remove session')}
        description={t('Remove “{title}”?', { title: sessionPrimaryLabel(session) })}
        onClose={() => {
          if (!removeBusy) setRemoveOpen(false)
        }}
        footer={(
          <>
            <Button type="text" disabled={removeBusy} onClick={() => setRemoveOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button danger loading={removeBusy} onClick={() => void confirmRemove()}>
              {t('Remove')}
            </Button>
          </>
        )}
      >
        {removeError !== null ? (
          <Alert type="error" showIcon message={removeError} />
        ) : (
          <p className="text-[12px] leading-relaxed text-muted">
            {t('The session is deleted. Its worktree and files are kept.')}
          </p>
        )}
      </Dialog>
    </div>
  )
}
