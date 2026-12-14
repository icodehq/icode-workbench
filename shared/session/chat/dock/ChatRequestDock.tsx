import type { ChatRequest } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'

import { ChatRequestCard } from './ChatRequestCard'

export interface ChatRequestDockProps {
  requests: ChatRequest[]
  translate: SessionTranslate
  onPermission: (requestId: string, decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (requestId: string, answers: string[]) => Promise<void>
}

export function ChatRequestDock({ requests, translate, onPermission, onQuestion }: ChatRequestDockProps) {
  if (requests.length === 0) return null
  return (
    <div className="chat-dock">
      {requests.slice(0, 1).map((request) => (
        <ChatRequestCard
          key={request.requestId}
          request={request}
          translate={translate}
          onPermission={(decision) => onPermission(request.requestId, decision)}
          onQuestion={(answers) => onQuestion(request.requestId, answers)}
        />
      ))}
      {requests.length > 1 ? (
        <span className="chat-dock-more">{requests.length - 1} more request(s)</span>
      ) : null}
    </div>
  )
}
