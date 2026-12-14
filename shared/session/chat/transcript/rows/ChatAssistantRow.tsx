import ReactMarkdown from 'react-markdown'

import type { ChatRow } from '@shared/chat/projection'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'

import { rehypeChatWordFade } from '../../rehype-chat-word-fade'
import { useChatPacedText } from '../../use-chat-paced-text'

function AssistantMarkdown({ text, fading }: { text: string; fading: boolean }) {
  return (
    <div
      className="chat-markdown"
      data-word-fade={fading ? '' : undefined}
      data-block-fade={fading ? '' : undefined}
    >
      <ReactMarkdown
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={fading
          ? [...markdownRehypePlugins, rehypeChatWordFade]
          : markdownRehypePlugins}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

function PacedAssistantMarkdown({
  text,
  paceKey,
  streaming,
}: {
  text: string
  paceKey: string
  streaming: boolean
}) {
  const paced = useChatPacedText(paceKey, text, streaming)
  return <AssistantMarkdown text={paced.text} fading={paced.fading} />
}

function ChatAssistantBody({ row }: { row: Extract<ChatRow, { kind: 'assistant' }> }) {
  if (row.paceKey === undefined) {
    return <AssistantMarkdown text={row.text} fading={false} />
  }
  return (
    <PacedAssistantMarkdown
      text={row.text}
      paceKey={row.paceKey}
      streaming={row.streaming === true}
    />
  )
}

export function ChatAssistantRow({ row }: { row: Extract<ChatRow, { kind: 'assistant' }> }) {
  return (
    <div className="chat-row chat-assistant">
      <ChatAssistantBody row={row} />
    </div>
  )
}
