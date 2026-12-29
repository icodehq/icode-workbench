import type { ChatRequest } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatRequestCard } from './ChatRequestCard'
import { ChatRequestReceipt } from './ChatRequestReceipt'

export interface ChatRequestDockProps {
  requests: ChatRequest[]
  resolved?: ChatRequest | null
  translate: SessionTranslate
  onPermission: (requestId: string, decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (requestId: string, answers: string[]) => Promise<void>
}

export function ChatRequestDock({
  requests,
  resolved = null,
  translate,
  onPermission,
  onQuestion,
}: ChatRequestDockProps) {
  if (requests.length === 0 && resolved === null) return null
  return (
    <div className="chat-dock chat-request-dock">
      {requests.slice(0, 1).map((request) => (
        <ChatRequestCard
          key={request.requestId}
          request={request}
          translate={translate}
          label={translate(request.kind === 'question' ? 'Request · Question' : 'Request · Permission')}
          alwaysLabel={translate('Allow for session')}
          onPermission={(decision) => onPermission(request.requestId, decision)}
          onQuestion={(answers) => onQuestion(request.requestId, answers)}
        />
      ))}
      {requests.length > 1 ? (
        <span className="chat-dock-more">{requests.length - 1} more request(s)</span>
      ) : null}
      {resolved !== null ? (
        <ChatRequestReceipt request={resolved} translate={translate} />
      ) : null}
    </div>
  )
}
