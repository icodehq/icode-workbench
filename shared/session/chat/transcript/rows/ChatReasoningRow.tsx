import { memo } from 'react'
import ReactMarkdown from 'react-markdown'

import type { ChatReasoningRowData } from '@shared/chat/projection'
import { useT } from '@shared/i18n'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'
import { formatChatDuration } from '../../format-duration'

export const ChatReasoningBody = memo(function ChatReasoningBody({ text }: { text: string }) {
  return (
    <div className="chat-reasoning-body chat-markdown">
      <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins}>
        {text}
      </ReactMarkdown>
    </div>
  )
})

export const ChatReasoningRow = memo(function ChatReasoningRow({
  row,
}: {
  row: ChatReasoningRowData
}) {
  const translate = useT()
  const [open, setOpen] = useChatDisclosure(row.reasoningKey ?? row.id)
  const title = row.title ?? (
    row.durationMs !== undefined
      ? translate('Thought for {duration}', { duration: formatChatDuration(row.durationMs) })
      : translate('Thought for a moment')
  )
  return (
    <div className="chat-reasoning">
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        chevron="end"
        summary={<span className="chat-reasoning-title">{title}</span>}
      >
        <ChatReasoningBody text={row.text} />
      </ChatDisclosure>
    </div>
  )
})
