import { memo } from 'react'
import ReactMarkdown from 'react-markdown'

import type { ChatRow } from '@shared/chat/projection'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'

import { ChatDisclosure } from '../../ChatDisclosure'
import { useChatDisclosure } from '../../chat-disclosure-store'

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
  row: Extract<ChatRow, { kind: 'reasoning' }>
}) {
  const [open, setOpen] = useChatDisclosure(row.reasoningKey ?? row.id)
  return (
    <div className="chat-reasoning">
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        chevron="end"
        summary={<span className="chat-reasoning-title">{row.title ?? 'Thought for a moment'}</span>}
      >
        <ChatReasoningBody text={row.text} />
      </ChatDisclosure>
    </div>
  )
})
