import type { ReactNode } from 'react'

import { useT } from '@shared/i18n'
import { ArrowUp } from '@shared/ui/icons'

import { ChatCopyButton } from './ChatCopyButton'
import { ChatMessageTimestamp } from './ChatMessageTimestamp'

export interface ChatMessageActionsProps {
  text: string
  timestamp?: number
  /** The newest response keeps its controls visible; older responses reveal on hover. */
  latest: boolean
  onScrollToTop: () => void
  /** A row action of its own, drawn beside Copy. */
  action?: ReactNode
}

export function ChatMessageActions({
  text,
  timestamp,
  latest,
  onScrollToTop,
  action,
}: ChatMessageActionsProps) {
  const translate = useT()
  const scrollLabel = translate('Scroll this message to top')
  return (
    <div
      className={`chat-message-actions${latest ? '' : ' is-hover-only'}`}
      data-chat-find-skip=""
    >
      {text.trim() !== '' ? <ChatCopyButton text={text} /> : null}
      {action}
      <button
        type="button"
        className="chat-action-button"
        aria-label={scrollLabel}
        title={scrollLabel}
        onClick={onScrollToTop}
      >
        <ArrowUp className="size-3.5" aria-hidden="true" />
      </button>
      <ChatMessageTimestamp timestamp={timestamp} />
    </div>
  )
}
