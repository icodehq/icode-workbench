import { memo } from 'react'

import type { ChatRow } from '@shared/chat/projection'

import { ChatAssistantRow } from './rows/ChatAssistantRow'
import { ChatFileRow } from './rows/ChatFileRow'
import { ChatNoticeRow } from './rows/ChatNoticeRow'
import { ChatReasoningRow } from './rows/ChatReasoningRow'
import { ChatUserRow } from './rows/ChatUserRow'
import { ChatToolsRow } from './tools/ChatToolsRow'

/** Rows come from the memoized projection, so identity is a safe skip test. */
export const ChatRowView = memo(function ChatRowView({
  row,
  attachmentPreviewPath,
}: {
  row: ChatRow
  attachmentPreviewPath: (attachmentId: string) => string
}) {
  if (row.kind === 'user') {
    return <ChatUserRow row={row} attachmentPreviewPath={attachmentPreviewPath} />
  }
  if (row.kind === 'assistant') return <ChatAssistantRow row={row} />
  if (row.kind === 'reasoning') return <ChatReasoningRow row={row} />
  if (row.kind === 'tools') {
    return <ChatToolsRow items={row.items} disclosureKey={row.id} />
  }
  if (row.kind === 'file') return <ChatFileRow row={row} />
  if (row.kind === 'plan' || row.kind === 'notice' || row.kind === 'receipt') {
    return <ChatNoticeRow row={row} />
  }
  return null
})
