import type { ChatRequest } from '@shared/client/types/chat'
import type { BotGroup, BotGroupPendingRequestEntry, BotGroupRespondInput } from '@shared/client/types/group'
import { ChatRequestCard } from '@shared/session/chat/dock/ChatRequestCard'
import { requestPayload } from '@shared/session/chat/dock/request-payload'
import { useT } from '../i18n'

export interface BotGroupApprovalDockProps {
  group: BotGroup
  onRespond: (
    requestId: string,
    input: BotGroupRespondInput,
  ) => Promise<void>
}

function toChatRequest(entry: BotGroupPendingRequestEntry): ChatRequest {
  return {
    requestId: entry.request.requestId,
    turnId: entry.request.turnId,
    kind: entry.request.kind,
    state: 'pending',
    payload: entry.request.payload,
    createdAt: entry.createdAt,
  }
}

export function BotGroupApprovalDock({ group, onRespond }: BotGroupApprovalDockProps) {
  const t = useT()
  if (group.pendingRequests.length === 0) return null
  return (
    <div className="chat-dock flex flex-col gap-2" aria-label={t('Member approvals')}>
      {group.pendingRequests.map((entry) => {
        const request = toChatRequest(entry)
        const payload = requestPayload(request)
        const tool = typeof payload.tool === 'string'
          ? payload.tool
          : typeof payload.name === 'string'
            ? payload.name
            : ''
        const kindLabel = entry.request.kind === 'question'
          ? t('Question')
          : tool !== '' ? tool : t('Permission')
        const label = t('Member approval · {kind} · {member}', {
          kind: kindLabel,
          member: entry.memberName,
        })
        const member = group.members.find((candidate) => candidate.id === entry.memberId)
        const offline = member !== undefined && !member.hostOnline
        const meta = (
          <div className="text-[11px] leading-relaxed text-muted">
            {t('{member} is asking in {room}.', { member: entry.memberName, room: group.name })}
          </div>
        )
        const note = (
          <div className="mt-1 text-[10.5px] leading-relaxed text-muted">
            {t('Every member in the room sees this request; the first answer wins.')}
            {offline ? (
              <span className="block text-warning">
                {t('The member’s computer is offline. Reconnect it before answering.')}
              </span>
            ) : null}
          </div>
        )
        return (
          <ChatRequestCard
            key={`${entry.turnId}:${entry.request.requestId}`}
            request={request}
            translate={t}
            label={label}
            meta={meta}
            note={note}
            alwaysLabel={t('Allow for session')}
            hideAlways={payload.allowAlways === false}
            onPermission={(decision) => onRespond(entry.request.requestId, { decision })}
            onQuestion={(answers) => onRespond(entry.request.requestId, { answers })}
          />
        )
      })}
    </div>
  )
}
