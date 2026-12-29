import type { ChatLiveLine } from '@shared/chat/projection'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'

import { ChatDisclosure } from '../ChatDisclosure'
import { ChatSpinner } from '../ChatSpinner'
import { useChatDisclosure } from '../chat-disclosure-store'
import { formatChatDuration } from '../format-duration'
import { useNow } from '../use-now'
import { ChatReasoningBody } from './rows/ChatReasoningRow'

export function ChatLiveLineView({
  line,
  translate,
  startedAt,
  onStop,
}: {
  line: ChatLiveLine
  translate: SessionTranslate
  startedAt?: string
  onStop?: () => void
}) {
  const [open, setOpen] = useChatDisclosure(line.reasoning?.key)
  const parsedStart = startedAt === undefined ? Number.NaN : Date.parse(startedAt)
  const now = useNow(Number.isFinite(parsedStart))
  const elapsed = Number.isFinite(parsedStart) && now >= parsedStart
    ? formatChatDuration(now - parsedStart)
    : null
  const label = line.label === 'thinking'
    ? translate('Thinking')
    : line.label === 'compacting'
      ? translate('Compacting…')
      : line.label === 'waiting'
        ? line.waitingKind === 'question'
          ? translate('Waiting for an answer')
          : translate('Waiting for approval')
        : translate('Working…')
  const tone = line.label === 'waiting' ? 'waiting' : 'working'
  const indicator = line.label === 'waiting'
    ? <span className="chat-status-dot-icon" aria-hidden="true" />
    : <ChatSpinner />
  return (
    <div className="chat-live-line" data-tone={tone} role="status">
      <span className="chat-live-line-indicator">{indicator}</span>
      {line.reasoning === null ? (
        <span className="chat-live-line-label">{label}</span>
      ) : (
        <ChatDisclosure
          open={open}
          onOpenChange={setOpen}
          chevron="end"
          summary={<span className="chat-live-line-label">{label}</span>}
        >
          <ChatReasoningBody text={line.reasoning.text} />
        </ChatDisclosure>
      )}
      {elapsed !== null ? <span className="chat-live-line-time">{elapsed}</span> : null}
      {onStop !== undefined ? (
        <Button
          className="chat-live-stop"
          size="xs"
          variant="secondary"
          aria-label={translate('Stop')}
          onClick={onStop}
        >
          {translate('Stop')}
        </Button>
      ) : null}
    </div>
  )
}
