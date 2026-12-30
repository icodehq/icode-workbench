import { useCallback, useMemo, useRef } from 'react'

import type { ChatSubagent } from '@shared/client/types/chat'
import { projectSubagentChat } from '@shared/chat/projection'
import type { ChatTranscriptState } from '@shared/chat/types'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { ChatTranscript } from '../transcript/ChatTranscript'
import { useChatTranscriptScroll } from '../transcript/useChatTranscriptScroll'

export interface ChatSubagentViewProps {
  hostId: string
  sessionId: string
  agentId: string
  agent: ChatSubagent | null
  state: ChatTranscriptState
  visible: boolean
  sessionState: string | undefined
  /** Absolute workspace root used to shorten file paths in the transcript. */
  workspaceRoot?: string
  attachmentPreviewPath: (attachmentId: string) => string
  onLoadHistory: (agentId: string, before?: number) => Promise<number>
  onRetry: () => void
  onOpenSubagent: (agentId: string) => void
  translate: SessionTranslate
}

export function ChatSubagentView({
  hostId,
  sessionId,
  agentId,
  agent,
  state,
  visible,
  sessionState,
  workspaceRoot,
  attachmentPreviewPath,
  onLoadHistory,
  onRetry,
  onOpenSubagent,
  translate,
}: ChatSubagentViewProps) {
  const transcript = state.subagentTranscripts[agentId]
  const transcriptRef = useRef(transcript)
  transcriptRef.current = transcript
  const loadHistoryRef = useRef(onLoadHistory)
  loadHistoryRef.current = onLoadHistory

  const loadOlder = useCallback(async () => {
    const current = transcriptRef.current
    if (current === undefined || !current.hasMore) return 0
    const oldest = current.items.reduce(
      (min, item) => Math.min(min, item.ordinal),
      Number.MAX_SAFE_INTEGER,
    )
    if (!Number.isFinite(oldest)) return 0
    return loadHistoryRef.current(agentId, oldest)
  }, [agentId])

  const projection = useMemo(
    () => projectSubagentChat(state, agentId, workspaceRoot === undefined ? {} : { workspaceRoot }),
    [state, agentId, workspaceRoot],
  )
  const scroll = useChatTranscriptScroll({
    hostId,
    sessionId: sessionId + ':subagent:' + agentId,
    visible,
    rows: projection.rows,
    liveLine: projection.liveLine,
    streaming: state.subagentStreaming,
    sessionState,
    hasMore: transcript?.hasMore ?? false,
    loadOlder,
  })

  if (transcript === undefined || (!transcript.loaded && transcript.error === null)) {
    return (
      <div className="chat-subagent-view" data-chat-subagent-view={agentId}>
        <div className="chat-state">{translate('Loading subagent…')}</div>
      </div>
    )
  }
  if (transcript.error !== null && !transcript.loaded) {
    return (
      <div className="chat-subagent-view" data-chat-subagent-view={agentId}>
        <div className="chat-state chat-state-error">
          <strong>{translate("The subagent transcript couldn't be loaded.")}</strong>
          <span>{transcript.error}</span>
          <Button size="sm" onClick={onRetry}>{translate('Retry')}</Button>
        </div>
      </div>
    )
  }
  const showEmpty = projection.rows.length === 0 && projection.liveLine === null
  return (
    <div className="chat-subagent-view" data-chat-subagent-view={agentId}>
      <ChatTranscript
        rows={scroll.visibleRows}
        hasOlder={scroll.hasOlder}
        showEmpty={showEmpty}
        emptyContent={(
          <div className="chat-state">
            {agent?.state === 'working'
              ? translate('Waiting for subagent output…')
              : translate('No subagent output yet.')}
          </div>
        )}
        session={null}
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
        onOpenSubagent={onOpenSubagent}
        scrollMessageToTop={scroll.scrollRowToTop}
        translate={translate}
      />
    </div>
  )
}
