import { useEffect, useMemo, useState } from 'react'

import type { BotGroup, BotGroupReceipt, BotGroupRespondInput } from '@shared/client/types/group'
import { buildGroupApprovalView } from '@shared/group/group-view-model'
import { ChatRequestCard } from '@shared/session/chat/dock/ChatRequestCard'
import { requestPayload } from '@shared/session/chat/dock/request-payload'
import { Button } from '@shared/ui'
import { useT } from '../i18n'

export interface BotGroupApprovalDockProps {
  group: BotGroup
  selectedMemberId?: string | null
  onSelectMember?: (memberId: string | null) => void
  onRespond: (
    requestId: string,
    input: BotGroupRespondInput,
  ) => Promise<void>
  onCancelRequest?: (memberId: string) => void
}

function GroupReceiptLine({ receipt }: { receipt: BotGroupReceipt }) {
  const t = useT()
  const label = receipt.kind === 'answer'
    ? t('{name} answered', { name: receipt.memberName })
    : t('{name} approval', { name: receipt.memberName })
  return (
    <div className="chat-receipt" data-receipt-id={receipt.id}>
      <span aria-hidden="true">✓</span>
      <span>{label}</span>
      {receipt.detail !== '' ? (
        <><span>·</span><span className="min-w-0 truncate" title={receipt.detail}>{receipt.detail}</span></>
      ) : null}
      {receipt.decision !== '' ? (<><span>·</span><span>{receipt.decision}</span></>) : null}
      {receipt.actor !== '' ? <span className="chat-receipt-by">{receipt.actor}</span> : null}
    </div>
  )
}

export function BotGroupApprovalDock({
  group,
  selectedMemberId = null,
  onSelectMember,
  onRespond,
  onCancelRequest,
}: BotGroupApprovalDockProps) {
  const t = useT()
  const view = useMemo(() => buildGroupApprovalView(group), [group])
  const pending = view.pending
  const receipts = view.receipts
  const [localSelected, setLocalSelected] = useState<string | null>(null)
  const activeSelectedId = onSelectMember === undefined ? localSelected : selectedMemberId
  const selectMember = onSelectMember ?? setLocalSelected
  const chosen = pending.find((entry) => entry.entry.memberId === activeSelectedId) ?? pending[0]
  useEffect(() => {
    if (pending.length === 0) {
      if (activeSelectedId !== null) selectMember(null)
      return
    }
    if (activeSelectedId !== null && !pending.some((entry) => entry.entry.memberId === activeSelectedId)) {
      selectMember(null)
    }
  }, [activeSelectedId, pending, selectMember])
  if (pending.length === 0 && receipts.length === 0) return null
  return (
    <>
      {pending.length > 0 ? (
        <div className="chat-dock flex flex-col gap-2" aria-label={t('Member approvals')}>
          <div className="group-request-dock">
            {pending.length > 1 ? (
              <div className="group-request-switcher" role="tablist" aria-label={t('Waiting members')}>
                {pending.map((entry) => {
                  const selected = chosen?.entry.memberId === entry.entry.memberId
                  const kindLabel = entry.entry.request.kind === 'question' ? t('Question') : t('Approval')
                  return (
                    <button
                      key={`${entry.entry.memberId}:${entry.request.requestId}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-request-member={entry.entry.memberId}
                      className={`group-request-chip${selected ? ' is-selected' : ''}`}
                      onClick={() => selectMember(entry.entry.memberId)}
                    >
                      <span className="group-request-chip-dot" aria-hidden="true" />
                      {entry.entry.memberName} · {kindLabel}
                    </button>
                  )
                })}
              </div>
            ) : null}
            {pending.map((entry) => {
              const request = entry.request
              const payload = requestPayload(request)
              const tool = typeof payload.tool === 'string'
                ? payload.tool
                : typeof payload.name === 'string'
                  ? payload.name
                  : ''
              const kindLabel = entry.entry.request.kind === 'question'
                ? t('Question')
                : tool !== '' ? tool : t('Permission')
              const label = t('Member approval · {kind} · {member}', {
                kind: kindLabel,
                member: entry.entry.memberName,
              })
              const member = group.members.find((candidate) => candidate.id === entry.entry.memberId)
              const offline = member !== undefined && !member.hostOnline
              const meta = (
                <div className="text-[11px] leading-relaxed text-muted">
                  {t('{member} is asking in {room}.', {
                    member: entry.entry.memberName,
                    room: group.name,
                  })}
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
                  {onCancelRequest !== undefined ? (
                    <span className="block pt-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onCancelRequest(entry.entry.memberId)}
                      >
                        {t('Cancel request')}
                      </Button>
                    </span>
                  ) : null}
                </div>
              )
              const selected = chosen?.entry.memberId === entry.entry.memberId
              return (
                <div
                  key={`${entry.entry.turnId}:${request.requestId}`}
                  hidden={!selected && pending.length > 1}
                  data-group-request-card={entry.entry.memberId}
                >
                  <ChatRequestCard
                    request={request}
                    translate={t}
                    label={label}
                    meta={meta}
                    note={note}
                    alwaysLabel={t('Allow for session')}
                    hideAlways={payload.allowAlways === false}
                    onPermission={(decision) => onRespond(request.requestId, { decision })}
                    onQuestion={(answers) => onRespond(request.requestId, { answers })}
                  />
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
      {receipts.length > 0 ? (
        <div className="chat-dock group-request-receipts" aria-label={t('Request receipts')}>
          {receipts.slice(-8).map((receipt) => (
            <GroupReceiptLine key={receipt.id} receipt={receipt} />
          ))}
        </div>
      ) : null}
    </>
  )
}
