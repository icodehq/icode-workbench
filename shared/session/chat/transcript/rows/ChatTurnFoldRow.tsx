import type { ChatFoldableRow, ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { formatChatDuration } from '../../format-duration'
import { ChatToolsRow } from '../tools/ChatToolsRow'
import { ChatWorkRow } from '../tools/ChatWorkRow'
import { ChatReasoningRow } from './ChatReasoningRow'

function FoldedRow({ row }: { row: ChatFoldableRow }) {
  if (row.kind === 'reasoning') return <ChatReasoningRow row={row} />
  if (row.kind === 'tools') return <ChatToolsRow items={row.items} disclosureKey={row.id} />
  return <ChatWorkRow row={row} />
}

/** Settled-turn work folded behind a "Worked for…" disclosure, like Orca's turn fold. */
export function ChatTurnFoldRow({ row }: { row: Extract<ChatRow, { kind: 'turn-fold' }> }) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(row.id)
  const label = row.durationMs !== undefined
    ? translate('Worked for {duration}', { duration: formatChatDuration(row.durationMs) })
    : translate('Worked')
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className="chat-turn-fold"
      summaryClassName="chat-tools-summary"
      chevron="start"
      summary={<span className="chat-tools-label">{label}</span>}
    >
      <div className="chat-turn-fold-rows">
        {row.rows.map((hidden) => <FoldedRow key={hidden.id} row={hidden} />)}
      </div>
    </ChatDisclosure>
  )
}
