import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'

import type { ChatLiveLine, ChatRow } from '@shared/chat/projection'
import type { Session } from '@shared/client/types/session'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button, IconButton } from '@shared/ui'
import { ArrowDown } from '@shared/ui/icons'

import { ChatEmpty } from './ChatEmpty'
import { ChatLiveLineView } from './ChatLiveLine'
import { ChatRowView } from './ChatRowView'
import { ChatActionsContext } from './ChatActionsContext'
import { ChatSelectionQuote } from './actions/ChatSelectionQuote'
import { useChatTranscriptContextMenu } from './use-chat-transcript-context-menu'

/** Pages that land quickly (local reads) should not flash a label. */
const LOADING_LABEL_DELAY_MS = 200

function DelayedLoadingLabel({ translate }: { translate: SessionTranslate }) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), LOADING_LABEL_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return visible ? <>{translate('Loading earlier messages…')}</> : null
}

export interface ChatTranscriptProps {
  rows: ChatRow[]
  hasOlder: boolean
  showEmpty: boolean
  session: Session | null
  liveLine: ChatLiveLine | null
  leavingLine: ChatLiveLine | null
  pinned: boolean
  scrollRef: Ref<HTMLDivElement>
  transcriptRef: Ref<HTMLDivElement>
  sentinelRef: (node: HTMLDivElement | null) => void
  loadingEarlier: boolean
  loadFailed: boolean
  autoStopped: boolean
  autoLoadAvailable: boolean
  onScroll: () => void
  onLoadEarlier: () => void
  onJumpToLatest: () => void
  attachmentPreviewPath: (attachmentId: string) => string
  /** Replace the default new-conversation empty state (used for subagent views). */
  emptyContent?: ReactNode
  onOpenSubagent?: (agentId: string) => void
  onStopTurn?: () => void
  supportsTaskStop?: boolean
  stoppingKeys?: ReadonlySet<string>
  onStopTask?: (taskId: string) => void
  /** Scroll a row to the top of the transcript viewport. */
  scrollMessageToTop?: (element: HTMLElement | null) => void
  /** Append a selected passage to the composer as a Markdown quote. */
  onQuote?: (text: string) => void
  translate: SessionTranslate
}

export function ChatTranscript({
  rows,
  hasOlder,
  showEmpty,
  session,
  liveLine,
  leavingLine,
  pinned,
  scrollRef,
  transcriptRef,
  sentinelRef,
  loadingEarlier,
  loadFailed,
  autoStopped,
  autoLoadAvailable,
  onScroll,
  onLoadEarlier,
  onJumpToLatest,
  attachmentPreviewPath,
  emptyContent,
  onOpenSubagent,
  onStopTurn,
  supportsTaskStop = false,
  stoppingKeys,
  onStopTask,
  scrollMessageToTop,
  onQuote,
  translate,
}: ChatTranscriptProps) {
  const jumpLabel = translate('Jump to latest')
  const quoteRootRef = useRef<HTMLDivElement | null>(null)
  const assignTranscriptRef = useCallback((node: HTMLDivElement | null) => {
    quoteRootRef.current = node
    if (typeof transcriptRef === 'function') transcriptRef(node)
    else if (transcriptRef !== null) {
      (transcriptRef as { current: HTMLDivElement | null }).current = node
    }
  }, [transcriptRef])
  const actionsContext = useMemo(() => ({
    scrollMessageToTop: scrollMessageToTop ?? (() => undefined),
  }), [scrollMessageToTop])
  const contextMenu = useChatTranscriptContextMenu({
    rows,
    rootRef: quoteRootRef,
    translate,
    ...(onQuote === undefined ? {} : { onQuote }),
  })

  return (
    <ChatActionsContext.Provider value={actionsContext}>
      <div className="chat-viewport">
        <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
          <div
            className="chat-transcript"
            aria-live="polite"
            ref={assignTranscriptRef}
            onContextMenu={contextMenu.onContextMenu}
          >
          {hasOlder ? (
            <div ref={sentinelRef} className="chat-history-top" data-chat-older-history="">
              {loadFailed && !loadingEarlier ? (
                <span className="chat-history-error" role="alert">
                  <span>{translate("Couldn't load earlier messages.")}</span>
                  <Button size="xs" variant="ghost" onClick={onLoadEarlier}>
                    {translate('Retry')}
                  </Button>
                </span>
              ) : !autoLoadAvailable || autoStopped ? (
                <Button size="xs" variant="ghost" disabled={loadingEarlier} onClick={onLoadEarlier}>
                  {loadingEarlier ? translate('Loading…') : translate('Load earlier messages')}
                </Button>
              ) : (
                <span role="status" aria-live="polite" className="chat-history-status">
                  {loadingEarlier ? <DelayedLoadingLabel translate={translate} /> : null}
                </span>
              )}
            </div>
          ) : null}
          {showEmpty
            ? (emptyContent ?? <ChatEmpty session={session} translate={translate} />)
            : null}
          {rows.map((row) => {
            const rowLiveLine = row.kind === 'turn-status' && liveLine?.turnId === row.turnId
              ? liveLine
              : null
            return (
              <ChatRowView
                key={row.id}
                row={row}
                attachmentPreviewPath={attachmentPreviewPath}
                translate={translate}
                onOpenSubagent={onOpenSubagent}
                liveLine={rowLiveLine}
                {...(onStopTurn === undefined ? {} : { onStopTurn })}
                supportsTaskStop={supportsTaskStop}
                stoppingKeys={stoppingKeys}
                {...(onStopTask === undefined ? {} : { onStopTask })}
              />
            )
          })}
          {liveLine !== null && !rows.some((row) => row.kind === 'turn-status' && row.turnId === liveLine.turnId) ? (
            <ChatLiveLineView line={liveLine} translate={translate} />
          ) : liveLine === null && leavingLine !== null && leavingLine.turnId === 'pending' ? (
            <div className="chat-live-leave">
              <ChatLiveLineView line={leavingLine} translate={translate} />
            </div>
          ) : null}
          </div>
        </div>

        <ChatSelectionQuote
          rootRef={quoteRootRef}
          enabled={onQuote !== undefined && !contextMenu.menuOpen}
          onAdd={(text) => onQuote?.(text)}
        />
        {contextMenu.menu}

        {/* Kept mounted so the fade-out plays; hidden state is inert and out of the tree. */}
        <IconButton
        className="chat-jump bg-panel/80 shadow-sidebar backdrop-blur-md transition-[opacity,translate,background-color] hover:bg-panel data-[shown=false]:pointer-events-none data-[shown=false]:translate-y-1 data-[shown=false]:opacity-0"
        size="round"
        label={jumpLabel}
        icon={<ArrowDown className="size-4" />}
        data-shown={!pinned}
        aria-hidden={pinned || undefined}
        inert={pinned || undefined}
        tabIndex={pinned ? -1 : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onJumpToLatest}
        />
      </div>
    </ChatActionsContext.Provider>
  )
}
