import type { ChatLiveLine, ChatTurnStatusRowData } from '@shared/chat/projection'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatLiveLineView } from '../ChatLiveLine'

export function ChatTurnStatusRow({
  row,
  liveLine,
  translate,
  onStop,
}: {
  row: ChatTurnStatusRowData
  liveLine: ChatLiveLine | null
  translate: SessionTranslate
  onStop?: () => void
}) {
  const line: ChatLiveLine = liveLine !== null && liveLine.turnId === row.turnId
    ? liveLine
    : {
        turnId: row.turnId,
        label: row.state === 'compacting'
          ? 'compacting'
          : row.state === 'waiting'
            ? 'waiting'
            : 'working',
        ...(row.waitingKind === undefined ? {} : { waitingKind: row.waitingKind }),
        ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
        reasoning: null,
      }
  return (
    <div
      className="chat-turn-status"
      data-chat-turn-status={row.turnId}
      data-state={row.state}
    >
      <ChatLiveLineView
        line={line}
        translate={translate}
        startedAt={row.startedAt}
        onStop={onStop}
      />
    </div>
  )
}
