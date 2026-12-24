import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import { listHarnesses } from '@shared/client/api/harnesses'
import type { ChatSubagent } from '@shared/client/types/chat'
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
import { collectChatWork, normalizeSubagentState, stopTaskKey } from '@shared/chat/subagents'
import { ChatComposer, type ChatComposerHandle } from './composer/ChatComposer'
import { ChatQueueCards } from './queue/ChatQueueCards'
import { ChatRequestDock } from './dock/ChatRequestDock'
import { ChatTerminalBanner } from './ChatTerminalBanner'
import { ChatTranscript } from './transcript/ChatTranscript'
import { useChatTranscriptScroll } from './transcript/useChatTranscriptScroll'
import { useChatSessionReconcile } from './use-chat-session-reconcile'
import { useChatTaskStop } from './use-chat-task-stop'
import { ChatBackgroundTasksDock } from './work/ChatBackgroundTasksDock'
import { ChatSubagentStatusBar } from './work/ChatSubagentStatusBar'
import { ChatSubagentView } from './work/ChatSubagentView'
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
  /** Bot chats only Stop or Resume; no fresh restart or per-chat removal. */
  allowRestart?: boolean
  allowRemove?: boolean
  /** Translation key for the terminal composer hint. */
  terminalPlaceholder?: string
  /** Override the new-conversation empty state (Bot workspaces). */
  emptyContent?: ReactNode
  /** Extra dock content rendered directly above the composer (Bot worker strip/requests). */
  preComposer?: ReactNode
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
  allowRestart = true,
  allowRemove = true,
  terminalPlaceholder,
  emptyContent,
  preComposer,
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

  const work = useMemo(() => collectChatWork(state.items), [state.items])
  const stopRequest = useCallback((taskId?: string) => store.stopBackgroundTask(taskId), [store])
  const taskStop = useChatTaskStop(work.tasks, state.supportsTaskStop, stopRequest)
  const sessionKey = `${hostId}:${sessionId}`
  const [openAgent, setOpenAgent] = useState<{ sessionKey: string; agentId: string } | null>(null)
  const openAgentId = openAgent !== null && openAgent.sessionKey === sessionKey ? openAgent.agentId : null
  const openSubagent = useCallback((agentId: string) => {
    if (agentId === '') return
    setOpenAgent({ sessionKey, agentId })
  }, [sessionKey])
  const closeSubagent = useCallback(() => setOpenAgent(null), [])
  const agentById = useMemo(
    () => new Map(work.subagents.map((agent) => [agent.id, agent] as const)),
    [work.subagents],
  )
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const quoteToComposer = useCallback((text: string) => {
    composerRef.current?.appendQuote(text)
  }, [])
  const canQuote = openAgentId === null && session !== null && !terminal && !needsYou
    && session.state !== 'starting'
  const openAgentRecord = openAgentId === null ? undefined : agentById.get(openAgentId)
  const dockTasks = useMemo(
    () => work.tasks.filter((task) => (
      task.kind !== 'agent' || task.agentId === undefined || !agentById.has(task.agentId)
    )),
    [agentById, work.tasks],
  )
  const openAgentChain = useMemo<ChatSubagent[]>(() => {
    if (openAgentRecord === undefined) return []
    const chain: ChatSubagent[] = []
    const seen = new Set<string>()
    let cursor: ChatSubagent | undefined = openAgentRecord
    while (cursor !== undefined && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      chain.unshift(cursor)
      const parentId: string | undefined = cursor.parentId
      cursor = parentId !== undefined && parentId !== '' ? agentById.get(parentId) : undefined
    }
    return chain
  }, [agentById, openAgentRecord])
  const openAgentTask = useMemo(() => {
    if (openAgentRecord === undefined) return undefined
    if (openAgentRecord.taskId !== undefined) {
      const match = work.tasks.find(
        (task) => task.taskId === openAgentRecord.taskId || task.id === openAgentRecord.taskId,
      )
      if (match !== undefined) return match
    }
    return work.tasks.find((task) => task.agentId === openAgentRecord.id)
  }, [openAgentRecord, work.tasks])
  const openAgentStopId = openAgentTask !== undefined
    ? stopTaskKey(openAgentTask)
    : openAgentRecord?.taskId
  const openAgentCanStop = state.supportsTaskStop
    && openAgentRecord !== undefined
    && normalizeSubagentState(openAgentRecord.state) === 'working'
    && openAgentStopId !== undefined
    && openAgentStopId !== ''
  const openAgentStopping = openAgentStopId !== undefined && taskStop.stoppingKeys.has(openAgentStopId)
  const goBackFromSubagent = useCallback(() => {
    if (openAgentId === null) return
    const parentId = openAgentRecord?.parentId
    if (parentId !== undefined && parentId !== '' && agentById.has(parentId)) {
      openSubagent(parentId)
    } else {
      closeSubagent()
    }
  }, [agentById, closeSubagent, openAgentId, openAgentRecord, openSubagent])
  const loadSubagentHistory = useCallback(
    (agentId: string, before?: number) => store.loadSubagentHistory(
      agentId,
      before === undefined ? {} : { before },
    ),
    [store],
  )
  const retryOpenSubagent = useCallback(() => {
    if (openAgentId !== null) void store.loadSubagentHistory(openAgentId)
  }, [openAgentId, store])
  const stopOpenSubagent = useCallback(() => {
    if (openAgentStopId !== undefined && openAgentStopId !== '') {
      void taskStop.stopTask(openAgentStopId)
    }
  }, [openAgentStopId, taskStop.stopTask])
  const stopTaskFromDock = useCallback((taskId: string) => {
    void taskStop.stopTask(taskId)
  }, [taskStop.stopTask])
  const stopAllFromDock = useCallback(() => {
    void taskStop.stopAll()
  }, [taskStop.stopAll])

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

  useEffect(() => {
    if (openAgentId === null) return
    const transcript = state.subagentTranscripts[openAgentId]
    if (
      transcript === undefined
      || (!transcript.loaded && !transcript.loading && transcript.error === null)
    ) {
      void store.loadSubagentHistory(openAgentId)
    }
  }, [openAgentId, state.subagentTranscripts, store])

  useEffect(() => {
    if (!visible || openAgentId === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape'
        || event.defaultPrevented
        || event.metaKey
        || event.ctrlKey
        || event.altKey
      ) {
        return
      }
      const target = event.target
      if (target instanceof HTMLElement) {
        if (target.isContentEditable) return
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        if (target.closest('[role="dialog"], [role="menu"]') !== null) return
      }
      event.preventDefault()
      goBackFromSubagent()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goBackFromSubagent, openAgentId, visible])

  const mainVisible = visible && openAgentId === null
  const loadOlder = useCallback(() => store.loadOlder(), [store])
  const attachmentPreviewPath = useCallback(
    (attachmentId: string) => chatAttachmentPreviewPath(hostId, sessionId, attachmentId),
    [hostId, sessionId],
  )
  const scroll = useChatTranscriptScroll({
    hostId,
    sessionId,
    visible: mainVisible,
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
        allowRestart={allowRestart}
        allowRemove={allowRemove}
        onAction={onAction}
      />

      <div
        className="chat-main-pane"
        hidden={openAgentId !== null}
        inert={openAgentId !== null || undefined}
        aria-hidden={openAgentId !== null || undefined}
      >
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
          onOpenSubagent={openSubagent}
          scrollMessageToTop={scroll.scrollRowToTop}
          onQuote={canQuote ? quoteToComposer : undefined}
          emptyContent={emptyContent}
          translate={translate}
        />
      </div>

      {openAgentId !== null ? (
        <ChatSubagentView
          key={`${sessionKey}:${openAgentId}`}
          hostId={hostId}
          sessionId={sessionId}
          agentId={openAgentId}
          agent={openAgentRecord ?? null}
          state={state}
          visible={visible}
          sessionState={session?.state}
          attachmentPreviewPath={attachmentPreviewPath}
          onLoadHistory={loadSubagentHistory}
          onRetry={retryOpenSubagent}
          onOpenSubagent={openSubagent}
          translate={translate}
        />
      ) : null}

      <ChatRequestDock
        requests={projection.pendingRequests}
        translate={translate}
        onPermission={(requestId, decision) => store.respondPermission(requestId, decision)}
        onQuestion={(requestId, answers) => store.respondQuestion(requestId, answers)}
      />

      <ChatBackgroundTasksDock
        key={sessionKey}
        tasks={dockTasks}
        supportsTaskStop={state.supportsTaskStop}
        stoppingKeys={taskStop.stoppingKeys}
        stoppingAll={taskStop.stoppingAll}
        stopError={taskStop.error}
        translate={translate}
        onDismissError={taskStop.dismissError}
        onStopTask={stopTaskFromDock}
        onStopAll={stopAllFromDock}
        onOpenSubagent={openSubagent}
      />

      {openAgentId !== null ? (
        <ChatSubagentStatusBar
          agent={openAgentRecord ?? null}
          agentId={openAgentId}
          breadcrumb={openAgentChain}
          agents={work.subagents}
          canStop={openAgentCanStop}
          stopping={openAgentStopping}
          translate={translate}
          onBack={goBackFromSubagent}
          onOpenMain={closeSubagent}
          onOpenAgent={openSubagent}
          onStop={stopOpenSubagent}
        />
      ) : (
        <>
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

          {preComposer}

          <ChatComposer
            ref={composerRef}
            hostId={hostId}
            sessionId={sessionId}
            session={session}
            harness={harness}
            busy={busy}
            needsYou={needsYou}
            terminal={terminal}
            terminalPlaceholder={terminalPlaceholder}
            visible={visible}
            attachments={state.attachments}
            store={store}
            translate={translate}
            onSnapshotRefresh={() => setSnapshotNonce((value) => value + 1)}
            onRevealLatest={scroll.jumpToLatest}
          />
        </>
      )}
    </section>
  )
}
