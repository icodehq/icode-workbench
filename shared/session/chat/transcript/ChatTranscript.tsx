import type { RefObject } from 'react'

import type { ChatLiveLine, ChatRow } from '@shared/chat/projection'
import type { Session } from '@shared/client/types/session'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatEmpty } from './ChatEmpty'
import { ChatLiveLineView } from './ChatLiveLine'
import { ChatRowView } from './ChatRowView'

export interface ChatTranscriptProps {
  rows: ChatRow[]
  hiddenRows: number
  hasMore: boolean
  showEmpty: boolean
  session: Session | null
  liveLine: ChatLiveLine | null
  leavingLine: ChatLiveLine | null
  pinned: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  transcriptRef: RefObject<HTMLDivElement | null>
  onScroll: () => void
  onRevealEarlier: () => void
  onJumpToLatest: () => void
  translate: SessionTranslate
}

export function ChatTranscript({
  rows,
  hiddenRows,
  hasMore,
  showEmpty,
  session,
  liveLine,
  leavingLine,
  pinned,
  scrollRef,
  transcriptRef,
  onScroll,
  onRevealEarlier,
  onJumpToLatest,
  translate,
}: ChatTranscriptProps) {
  return (
    <>
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-transcript" aria-live="polite" ref={transcriptRef}>
          {hiddenRows > 0 || hasMore ? (
            <button
              type="button"
              className="chat-load-older"
              onClick={onRevealEarlier}
            >{hiddenRows > 0 ? translate('Show earlier messages') : translate('Load earlier messages')}</button>
          ) : null}
          {showEmpty ? <ChatEmpty session={session} translate={translate} /> : null}
          {rows.map((row) => <ChatRowView key={row.id} row={row} />)}
          {liveLine !== null ? (
            <ChatLiveLineView line={liveLine} translate={translate} />
          ) : leavingLine !== null ? (
            <div className="chat-live-leave">
              <ChatLiveLineView line={leavingLine} translate={translate} />
            </div>
          ) : null}
        </div>
      </div>

      {!pinned ? (
        <button className="chat-jump" type="button" onClick={onJumpToLatest}>
          {translate('Jump to latest')}
        </button>
      ) : null}
    </>
  )
}
