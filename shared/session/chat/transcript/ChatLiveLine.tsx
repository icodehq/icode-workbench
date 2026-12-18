import type { ChatLiveLine } from '@shared/chat/projection'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatDisclosure } from '../ChatDisclosure'
import { ChatSpinner } from '../ChatSpinner'
import { useChatDisclosure } from '../chat-disclosure-store'
import { ChatReasoningBody } from './rows/ChatReasoningRow'

export function ChatLiveLineView({ line, translate }: { line: ChatLiveLine; translate: SessionTranslate }) {
  const [open, setOpen] = useChatDisclosure(line.reasoning?.key)
  const label = line.label === 'thinking'
    ? translate('Thinking')
    : line.label === 'compacting'
      ? translate('Compacting context…')
      : translate('Working…')
  if (line.reasoning === null) {
    return (
      <div className="chat-live-line">
        <ChatSpinner />
        <span className="chat-live-line-label">{label}</span>
      </div>
    )
  }
  return (
    <div className="chat-live-line">
      <ChatSpinner />
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        chevron="end"
        summary={<span className="chat-live-line-label">{label}</span>}
      >
        <ChatReasoningBody text={line.reasoning.text} />
      </ChatDisclosure>
    </div>
  )
}
