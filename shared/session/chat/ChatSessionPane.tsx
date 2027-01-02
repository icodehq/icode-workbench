import { useCallback, useEffect, useRef, type ReactNode } from 'react'

import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import type { Session } from '@shared/client/types/session'
import { useChatController } from '@shared/chat/use-chat-controller'
import {
  type SessionStatusAction,
  type SessionStatusLabels,
} from '@shared/session/SessionStatusView'
import type { SessionActionKind, SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { ChatComposer, type ChatComposerHandle } from './composer/ChatComposer'
import { ChatQueueCards } from './queue/ChatQueueCards'
import { ChatRequestDock } from './dock/ChatRequestDock'
import { ChatSessionHeader } from './ChatSessionHeader'
import { ChatTerminalBanner } from './ChatTerminalBanner'
import { ChatTranscript } from './transcript/ChatTranscript'
import { useChatTranscriptScroll } from './transcript/useChatTranscriptScroll'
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
  /** Absolute workspace root used to shorten file paths in the transcript. */
  workspaceRoot?: string
  pendingAction?: SessionActionKind | 'close' | null
  /** Bot chats only Stop or Resume; no fresh restart or per-chat removal. */
  allowRestart?: boolean
  allowRemove?: boolean
  /** Translation key for the terminal composer hint. */
  terminalPlaceholder?: string
  /** Override the new-conversation empty state (Bot workspaces). */
  emptyContent?: ReactNode
  /** Container-owned content above the Session dock (Bot worker strip/requests). */
  containerDock?: ReactNode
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
  workspaceRoot,
  pendingAction = null,
  allowRestart = true,
  allowRemove = true,
  terminalPlaceholder,
  emptyContent,
  containerDock,
  labels,
  translate,
  onSessionSnapshot,
  onAction,
}: ChatSessionPaneProps) {
  const controller = useChatController({
    hostId,
    sessionId,
    visible,
    ...(sessionState === undefined ? {} : { sessionState }),
    ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
    ...(onSessionSnapshot === undefined ? {} : { onSessionSnapshot }),
  })
  const {
    store,
    state,
    session,
    harness,
    viewModel,
    busy,
    needsYou,
    terminal,
    refreshSnapshot,
    taskStop,
    stopTask,
    stopAllTasks,
    stopActive,
    openAgentId,
    openAgentRecord,
    openAgentChain,
    openAgentCanStop,
    openAgentStopping,
    openSubagent,
    closeSubagent,
    goBackFromSubagent,
    loadSubagentHistory,
    retryOpenSubagent,
    stopOpenSubagent,
    respondPermission,
    respondQuestion,
    updateQueued,
    deleteQueued,
    steerQueued,
    sendQueued,
    resumeQueue,
  } = controller
  const projection = viewModel.transcript
  const work = viewModel.work
  const sessionKey = `${hostId}:${sessionId}`
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const quoteToComposer = useCallback((text: string) => {
    composerRef.current?.appendQuote(text)
  }, [])
  const canQuote = openAgentId === null && session !== null && !terminal && !needsYou
    && session.state !== 'starting'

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

  const showEmpty = state.phase !== 'loading'
    && projection.rows.length === 0
    && projection.pendingRequests.length === 0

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
    <section className="chat-pane chat-session-pane" aria-label={title}>
      <ChatSessionHeader
        title={title}
        activity={viewModel.session.activity}
        translate={translate}
      />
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
          onStopTurn={stopActive}
          supportsTaskStop={state.supportsTaskStop}
          stoppingKeys={taskStop.stoppingKeys}
          onStopTask={stopTask}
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
          {...(workspaceRoot === undefined ? {} : { workspaceRoot })}
          attachmentPreviewPath={attachmentPreviewPath}
          onLoadHistory={loadSubagentHistory}
          onRetry={retryOpenSubagent}
          onOpenSubagent={openSubagent}
          translate={translate}
        />
      ) : null}

      <ChatBackgroundTasksDock
        key={sessionKey}
        tasks={viewModel.work.dockTasks}
        supportsTaskStop={state.supportsTaskStop}
        stoppingKeys={taskStop.stoppingKeys}
        stoppingAll={taskStop.stoppingAll}
        stopError={taskStop.error}
        translate={translate}
        onDismissError={taskStop.dismissError}
        onStopTask={stopTask}
        onStopAll={stopAllTasks}
        onOpenSubagent={openSubagent}
      />

      <ChatRequestDock
        requests={viewModel.requests.pending}
        resolved={viewModel.requests.latestResolved}
        translate={translate}
        onPermission={respondPermission}
        onQuestion={respondQuestion}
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
          {containerDock}

          <ChatQueueCards
            items={viewModel.queue.items}
            pause={viewModel.queue.pause}
            busy={viewModel.queue.busy}
            canSteer={viewModel.queue.canSteer}
            translate={translate}
            onEdit={updateQueued}
            onDelete={deleteQueued}
            onSteer={(queueId) => {
              scroll.jumpToLatest()
              return steerQueued(queueId)
            }}
            onSend={(queueId) => {
              scroll.jumpToLatest()
              return sendQueued(queueId)
            }}
            onResume={resumeQueue}
          />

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
            visible={mainVisible}
            attachments={state.attachments}
            store={store}
            contextUsage={viewModel.context.usage}
            translate={translate}
            onSnapshotRefresh={refreshSnapshot}
            onRevealLatest={scroll.jumpToLatest}
          />
        </>
      )}
    </section>
  )
}
