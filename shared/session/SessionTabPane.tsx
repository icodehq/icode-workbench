import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '../ui'
import type { Session, SessionState } from '../client/types/session'
import { TerminalPane } from '../terminal/TerminalPane'
import type { TerminalStatus } from '../terminal/terminal-controller'
import type { ResolvedTerminalFileLink } from '../terminal/links/file-link-paths'
import {
  SessionActionButtons,
  SessionStatusView,
  type SessionStatusAction,
  type SessionStatusLabels,
} from './SessionStatusView'
import {
  describeSessionLoadError,
  isTerminalSessionState,
  type SessionActionKind,
  type SessionTranslate,
} from './session-status'
import { useSessionSnapshot } from './use-session-snapshot'

export interface SessionTabData {
  key: string
  hostId: string
  repoId: string
  worktreeId: string
  sessionId: string
  title: string
  /** Absolute worktree root when known; resolves terminal file links. */
  worktreePath?: string
  state: SessionState
  attachRevision: number
}

export interface SessionTabPaneProps {
  tab: SessionTabData
  visible: boolean
  isAdmin: boolean
  pendingAction?: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  translate: SessionTranslate
  socketOrigin?: string
  illustration?: ReactNode
  onSessionState: (state: SessionState) => void
  onSessionSnapshot: (session: Session) => void
  onAction: (action: SessionStatusAction) => void
  onOpenFile?: (target: ResolvedTerminalFileLink) => void
  onOpenPath?: (absolutePath: string) => void
  onRevealPath?: (absolutePath: string) => void
}

function statusNeedsSnapshot(status: TerminalStatus | null): boolean {
  if (status === null) return false
  return status.phase === 'ended'
    || status.phase === 'disconnected'
    || status.code === 'terminal_unavailable'
    || status.code === 'session_not_found'
}

/**
 * One session tab: a status page when the session has no terminal to attach to,
 * otherwise the live terminal. A terminal that dies after attaching keeps its
 * scrollback and gets lifecycle actions in its notice row.
 */
export function SessionTabPane({
  tab,
  visible,
  isAdmin,
  pendingAction = null,
  labels,
  translate,
  socketOrigin,
  illustration,
  onSessionState,
  onSessionSnapshot,
  onAction,
  onOpenFile,
  onOpenPath,
  onRevealPath,
}: SessionTabPaneProps) {
  const [status, setStatus] = useState<TerminalStatus | null>(null)
  const [sawAttach, setSawAttach] = useState(false)
  const previousState = useRef(tab.state)

  useEffect(() => {
    const previous = previousState.current
    previousState.current = tab.state
    const wasTerminal = previous === 'unavailable' || previous === 'exited' || previous === 'failed'
    const nowRunning = tab.state === 'live' || tab.state === 'starting'
    if (wasTerminal && nowRunning) {
      // A relaunch reused this tab instance: drop the stale attach error so the
      // new terminal can mount instead of the status page.
      setStatus(null)
      setSawAttach(false)
    }
  }, [tab.state])

  const terminalByTab = isTerminalSessionState(tab.state)
  const terminalByStatus = statusNeedsSnapshot(status)
  const snapshot = useSessionSnapshot(tab.hostId, tab.sessionId, {
    enabled: terminalByTab || terminalByStatus,
  })
  const snapshotLive = snapshot.session?.state === 'live'
    || snapshot.session?.state === 'starting'

  useEffect(() => {
    if (status === null) return
    if (status.phase === 'attached' || status.phase === 'streaming' || status.phase === 'ended') {
      setSawAttach(true)
    }
  }, [status])

  useEffect(() => {
    const next = snapshot.session
    if (next === null) return
    if (next.title !== tab.title || next.state !== tab.state) {
      onSessionSnapshot(next)
    }
  }, [onSessionSnapshot, snapshot.session, tab.state, tab.title])

  const showPage = !sawAttach
    && (terminalByTab || terminalByStatus)
    && !snapshotLive
  const loadError = snapshot.phase === 'error'
    ? describeSessionLoadError(snapshot.error, translate)
    : null
  const hostOffline = snapshot.error?.code === 'host_offline'
  const handleAction = (action: SessionStatusAction): void => {
    if (action === 'retry') {
      snapshot.reload()
      return
    }
    onAction(action)
  }

  if (showPage) {
    return (
      <SessionStatusView
        variant="page"
        session={snapshot.session}
        fallbackState={tab.state}
        title={tab.title}
        isAdmin={isAdmin}
        hostOffline={hostOffline}
        loading={snapshot.phase === 'loading'}
        loadError={loadError}
        pendingAction={pendingAction}
        labels={labels}
        illustration={illustration}
        translate={translate}
        onAction={handleAction}
      />
    )
  }

  return (
    <TerminalPane
      hostId={tab.hostId}
      sessionId={tab.sessionId}
      title={tab.title}
      visible={visible}
      socketOrigin={socketOrigin}
      translate={translate}
      worktreeId={tab.worktreeId}
      worktreePath={tab.worktreePath}
      sessionCwd={snapshot.session?.cwd}
      onOpenFile={onOpenFile}
      onOpenPath={onOpenPath}
      onRevealPath={onRevealPath}
      onSessionState={onSessionState}
      onStatusChange={setStatus}
      noticeActions={(next) => {
        const terminalSession = snapshot.session !== null
          && isTerminalSessionState(snapshot.session.state)
        const unavailable = next.code === 'terminal_unavailable'
          || next.code === 'session_not_found'
          || next.sessionState === 'unavailable'
        if (!terminalSession && !unavailable) return null
        if (snapshot.session === null) {
          if (snapshot.phase === 'error') {
            return (
              <Button size="sm" variant="ghost" onClick={snapshot.reload}>
                {labels.retry}
              </Button>
            )
          }
          return null
        }
        return (
          <SessionActionButtons
            session={snapshot.session}
            isAdmin={isAdmin}
            pendingAction={pendingAction}
            labels={labels}
            translate={translate}
            onAction={onAction}
          />
        )
      }}
    />
  )
}
