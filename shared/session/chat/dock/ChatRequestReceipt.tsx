import type { ChatRequest } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'

import { requestPayload } from './request-payload'

export function requestReceiptTitle(request: ChatRequest): string {
  const payload = requestPayload(request)
  if (request.kind === 'question') {
    const question = typeof payload.question === 'string' ? payload.question.trim() : ''
    return question !== '' ? question : 'Question'
  }
  const title = typeof payload.title === 'string' ? payload.title.trim() : ''
  return title !== '' ? title : 'Permission'
}

export function requestReceiptAnswer(request: ChatRequest, translate: SessionTranslate): string {
  const response = (request.response ?? {}) as Record<string, unknown>
  if (request.kind === 'question') {
    const answers = Array.isArray(response.answers)
      ? response.answers.map(String).filter((entry) => entry !== '')
      : []
    return answers.length > 0 ? answers.join(', ') : request.state
  }
  const decision = typeof response.decision === 'string' ? response.decision : request.state
  switch (decision) {
    case 'allow': return translate('Allowed once — you')
    case 'always': return translate('Allowed for this session — you')
    case 'deny': return translate('Denied — the turn will stop with a receipt')
    default: return decision
  }
}

export function ChatRequestReceipt({
  request,
  translate,
}: {
  request: ChatRequest
  translate: SessionTranslate
}) {
  const response = (request.response ?? {}) as Record<string, unknown>
  const denied = request.kind !== 'question' && response.decision === 'deny'
  const title = translate(requestReceiptTitle(request))
  const answer = requestReceiptAnswer(request, translate)
  return (
    <div
      className="chat-receipt chat-request-receipt"
      data-request-id={request.requestId}
      data-tone={denied ? 'error' : 'success'}
    >
      <span className={denied ? 'chat-receipt-icon-error' : undefined} aria-hidden="true">
        {denied ? '×' : '✓'}
      </span>
      <span className="chat-receipt-title">{title}</span>
      <span aria-hidden="true">·</span>
      <span className="chat-receipt-answer">{answer}</span>
    </div>
  )
}
