import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import { listHarnesses } from '@shared/client/api/harnesses'
import type { Session } from '@shared/client/types/session'
import type { Harness } from '@shared/client/types/harness'
import {
  type SessionStatusAction,
  type SessionStatusLabels,
} from '@shared/session/SessionStatusView'
import type { SessionActionKind, SessionTranslate } from '@shared/session/session-status'
import { useSessionSnapshot } from '@shared/session/use-session-snapshot'
import { Button } from '@shared/ui'
import { useChatSession } from '@shared/chat/use-chat-session'
import { projectChat } from '@shared/chat/projection'
import { ChatComposer } from './composer/ChatComposer'
import { ChatQueueCards } from './queue/ChatQueueCards'
import { ChatRequestDock } from './dock/ChatRequestDock'
import { ChatTerminalBanner } from './ChatTerminalBanner'
import { ChatTranscript } from './transcript/ChatTranscript'
import { useChatTranscriptScroll } from './transcript/useChatTranscriptScroll'
import { useChatSessionReconcile } from './use-chat-session-reconcile'
import './chat.css'

export interface ChatSessionPaneProps {
  hostId: string
  sessionId: string
  title: string
  visible: boolean
  isAdmin: boolean
  /** Lifecycle state known by the open workspace tab (updated immediately by session actions). */
  sessionState?: Session['state']
  pendingAction?: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  translate: SessionTranslate
  onSessionSnapshot?: (session: Session) => void
  onAction: (action: SessionStatusAction) => void
}

export function ChatSessionPane({
  hostId,
  sessionId,
  title,
  visible,
  isAdmin,
  sessionState,
  pendingAction = null,
  labels,
  translate,
  onSessionSnapshot,
  onAction,
}: ChatSessionPaneProps) {
  const { store, state } = useChatSession(hostId, sessionId)
  const [snapshotNonce, setSnapshotNonce] = useState(0)
  const snapshot = useSessionSnapshot(hostId, sessionId, {
    enabled: true,
    refreshKey: snapshotNonce,
  })
  const snapshotSession = snapshot.session
  const reloadSnapshot = snapshot.reload
  const snapshotStateRef = useRef(snapshotSession?.state)
  snapshotStateRef.current = snapshotSession?.state
  const previousTabState = useRef(sessionState)
  useEffect(() => {
    const previous = previousTabState.current
    previousTabState.current = sessionState
    if (sessionState === undefined || previous === sessionState) return
    if (snapshotStateRef.current === sessionState) return
    // A sidebar/tab lifecycle action updated the workspace tab before this
    // pane's snapshot poll noticed; fetch the new session snapshot at once.
    reloadSnapshot()
  }, [reloadSnapshot, sessionState])

  const session = useMemo(() => (
    snapshotSession !== null
    && sessionState !== undefined
    && (sessionState === 'live' || sessionState === 'starting')
    && (snapshotSession.state === 'failed'
      || snapshotSession.state === 'unavailable'
      || snapshotSession.state === 'exited')
      ? { ...snapshotSession, state: sessionState }
      : snapshotSession
  ), [sessionState, snapshotSession])
  const onSessionSnapshotRef = useRef(onSessionSnapshot)
  onSessionSnapshotRef.current = onSessionSnapshot
  const [harness, setHarness] = useState<Harness | null>(null)

  const reloadTranscript = useCallback(() => { void store.reload() }, [store])
  useChatSessionReconcile(session?.state, visible, reloadTranscript)

  const projection = useMemo(() => projectChat(state), [state])
  const activeTurn = store.activeTurn()
  const needsYou = projection.pendingRequests.length > 0
  const busy = activeTurn !== null
  const terminal = session !== null && (session.state === 'failed' || session.state === 'unavailable' || session.state === 'exited')

  useEffect(() => {
    if (snapshotSession === null) return
    onSessionSnapshotRef.current?.(snapshotSession)
  }, [snapshotSession])

  useEffect(() => {
    let cancelled = false
    listHarnesses(hostId)
      .then((result) => {
        if (cancelled) return
        setHarness(result.harnesses.find((entry) => entry.id === session?.harness) ?? null)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [hostId, session?.harness])

  useEffect(() => {
    if (!visible) return
    const timer = window.setInterval(() => setSnapshotNonce((value) => value + 1), 5000)
    return () => window.clearInterval(timer)
  }, [visible])

  const loadOlder = useCallback(() => store.loadOlder(), [store])
  const attachmentPreviewPath = useCallback(
    (attachmentId: string) => chatAttachmentPreviewPath(hostId, sessionId, attachmentId),
    [hostId, sessionId],
  )
  const scroll = useChatTranscriptScroll({
    hostId,
    sessionId,
    visible,
    rows: projection.rows,
    liveLine: projection.liveLine,
    streaming: state.streaming,
    sessionState: session?.state,
    hasMore: state.hasMore,
    loadOlder,
  })

  const showEmpty = state.phase !== 'loading' && projection.rows.length === 0 && projection.pendingRequests.length === 0

  if (state.phase === 'loading' && projection.rows.length === 0) {
    return <div className="chat-state">{translate('Loading chat…')}</div>
  }
  if (state.phase === 'error' && projection.rows.length === 0) {
    return (
      <div className="chat-state chat-state-error">
        <strong>{translate('The transcript could not be loaded.')}</strong>
        <span>{state.error}</span>
        <Button size="sm" onClick={() => void store.reload()}>{translate('Retry')}</Button>
      </div>
    )
  }

  return (
    <section className="chat-pane" aria-label={title}>
      <ChatTerminalBanner
        session={session}
        terminal={terminal}
        isAdmin={isAdmin}
        pendingAction={pendingAction}
        labels={labels}
        translate={translate}
        onAction={onAction}
      />

      <ChatTranscript
        rows={scroll.visibleRows}
        hasOlder={scroll.hasOlder}
        showEmpty={showEmpty}
        session={session}
        liveLine={projection.liveLine}
        leavingLine={scroll.leavingLine}
        pinned={scroll.pinned}
        scrollRef={scroll.scrollRef}
        transcriptRef={scroll.transcriptRef}
        sentinelRef={scroll.sentinelRef}
        loadingEarlier={scroll.loadingEarlier}
        loadFailed={scroll.loadFailed}
        autoStopped={scroll.autoStopped}
        autoLoadAvailable={scroll.autoLoadAvailable}
        onScroll={scroll.onScroll}
        onLoadEarlier={scroll.onLoadEarlier}
        onJumpToLatest={scroll.jumpToLatest}
        attachmentPreviewPath={attachmentPreviewPath}
        translate={translate}
      />

      <ChatRequestDock
        requests={projection.pendingRequests}
        translate={translate}
        onPermission={(requestId, decision) => store.respondPermission(requestId, decision)}
        onQuestion={(requestId, answers) => store.respondQuestion(requestId, answers)}
      />

      <ChatQueueCards
        items={state.queue}
        pause={state.queuePause}
        busy={busy}
        canSteer={busy && harness?.capabilities.chatSteer === true}
        translate={translate}
        onEdit={(queueId, text) => store.updateQueued(queueId, text)}
        onDelete={(queueId) => store.deleteQueued(queueId)}
        onSteer={(queueId) => {
          scroll.jumpToLatest()
          return store.steerQueued(queueId)
        }}
        onSend={(queueId) => {
          scroll.jumpToLatest()
          return store.sendQueued(queueId)
        }}
        onResume={() => { void store.resumeQueue() }}
      />

      <ChatComposer
        hostId={hostId}
        sessionId={sessionId}
        session={session}
        harness={harness}
        busy={busy}
        needsYou={needsYou}
        terminal={terminal}
        visible={visible}
        attachments={state.attachments}
        store={store}
        translate={translate}
        onSnapshotRefresh={() => setSnapshotNonce((value) => value + 1)}
        onRevealLatest={scroll.jumpToLatest}
      />
    </section>
  )
}
