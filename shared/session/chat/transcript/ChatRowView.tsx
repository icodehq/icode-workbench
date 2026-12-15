import { memo } from 'react'

import type { ChatRow } from '@shared/chat/projection'

import { ChatAssistantRow } from './rows/ChatAssistantRow'
import { ChatFileRow } from './rows/ChatFileRow'
import { ChatNoticeRow } from './rows/ChatNoticeRow'
import { ChatReasoningRow } from './rows/ChatReasoningRow'
import { ChatTurnFoldRow } from './rows/ChatTurnFoldRow'
import { ChatUserRow } from './rows/ChatUserRow'
import { ChatToolsRow } from './tools/ChatToolsRow'
import { ChatWorkRow } from './tools/ChatWorkRow'
import { ChatBackgroundTaskRow } from '../work/ChatBackgroundTaskRow'
import { ChatSubagentGroupRow } from '../work/ChatSubagentGroupRow'

const noopOpenSubagent = (): void => undefined

/** Rows come from the memoized projection, so identity is a safe skip test. */
export const ChatRowView = memo(function ChatRowView({
  row,
  attachmentPreviewPath,
  onOpenSubagent,
}: {
  row: ChatRow
  attachmentPreviewPath: (attachmentId: string) => string
  onOpenSubagent?: (agentId: string) => void
}) {
  if (row.kind === 'user') {
    return <ChatUserRow row={row} attachmentPreviewPath={attachmentPreviewPath} />
  }
  if (row.kind === 'assistant') return <ChatAssistantRow row={row} />
  if (row.kind === 'reasoning') return <ChatReasoningRow row={row} />
  if (row.kind === 'tools') {
    return <ChatToolsRow items={row.items} disclosureKey={row.id} />
  }
  if (row.kind === 'work') return <ChatWorkRow row={row} />
  if (row.kind === 'turn-fold') return <ChatTurnFoldRow row={row} />
  if (row.kind === 'background-task') return <ChatBackgroundTaskRow row={row} />
  if (row.kind === 'subagent-group') {
    return (
      <ChatSubagentGroupRow
        row={row}
        onOpenSubagent={onOpenSubagent ?? noopOpenSubagent}
      />
    )
  }
  if (row.kind === 'file') return <ChatFileRow row={row} />
  if (row.kind === 'plan' || row.kind === 'notice' || row.kind === 'receipt') {
    return <ChatNoticeRow row={row} />
  }
  return null
})
