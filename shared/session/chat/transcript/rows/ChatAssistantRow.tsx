import { memo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'

import type { ChatRow } from '@shared/chat/projection'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'

import { rehypeChatWordFade } from '../../rehype-chat-word-fade'
import { useChatPacedText } from '../../use-chat-paced-text'
import { useChatActionsContext } from '../ChatActionsContext'
import { ChatMessageActions } from '../actions/ChatMessageActions'
import {
  ChatMarkdownRowContext,
  chatMarkdownComponents,
} from '../actions/ChatCodeBlock'

// Markdown parsing is the expensive part of a transcript render; keep it tied
// to the text rather than to whichever parent re-rendered the pane.
const AssistantMarkdown = memo(function AssistantMarkdown({
  text,
  fading,
  rowKey,
}: {
  text: string
  fading: boolean
  rowKey: string
}) {
  return (
    <div
      className="chat-markdown"
      data-chat-quote-source=""
      data-word-fade={fading ? '' : undefined}
      data-block-fade={fading ? '' : undefined}
    >
      <ChatMarkdownRowContext.Provider value={rowKey}>
        <ReactMarkdown
          remarkPlugins={markdownRemarkPlugins}
          rehypePlugins={fading
            ? [...markdownRehypePlugins, rehypeChatWordFade]
            : markdownRehypePlugins}
          components={chatMarkdownComponents}
        >
          {text}
        </ReactMarkdown>
      </ChatMarkdownRowContext.Provider>
    </div>
  )
})

function PacedAssistantMarkdown({
  text,
  paceKey,
  streaming,
  rowKey,
}: {
  text: string
  paceKey: string
  streaming: boolean
  rowKey: string
}) {
  const paced = useChatPacedText(paceKey, text, streaming)
  return <AssistantMarkdown text={paced.text} fading={paced.fading} rowKey={rowKey} />
}

function ChatAssistantBody({
  row,
}: {
  row: Extract<ChatRow, { kind: 'assistant' }>
}) {
  if (row.paceKey === undefined) {
    return <AssistantMarkdown text={row.text} fading={false} rowKey={row.id} />
  }
  return (
    <PacedAssistantMarkdown
      text={row.text}
      paceKey={row.paceKey}
      streaming={row.streaming === true}
      rowKey={row.id}
    />
  )
}

export const ChatAssistantRow = memo(function ChatAssistantRow({
  row,
}: {
  row: Extract<ChatRow, { kind: 'assistant' }>
}) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const { scrollMessageToTop } = useChatActionsContext()
  const copyable = row.actions !== undefined && row.text.trim() !== ''
  return (
    <div
      ref={rowRef}
      className="chat-row chat-assistant"
      data-chat-message-id={copyable ? row.id : undefined}
    >
      <ChatAssistantBody row={row} />
      {row.actions !== undefined ? (
        <ChatMessageActions
          text={row.text}
          timestamp={row.timestamp}
          latest={row.actions.latest}
          onScrollToTop={() => scrollMessageToTop(rowRef.current)}
        />
      ) : null}
    </div>
  )
})
