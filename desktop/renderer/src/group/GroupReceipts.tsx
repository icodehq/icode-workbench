import { useState } from 'react'

import type { BotGroupReceipt } from '@shared/client/types/group'
import { ChatDisclosure } from '@shared/session/chat/ChatDisclosure'
import { useT, type Translator } from '../i18n'
import { receiptIsDenied } from './group-receipts'

function uniqueNonEmpty(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function receiptKindLabel(receipt: BotGroupReceipt, t: Translator): string {
  if (receipt.kind === 'approval') return t('Approval')
  if (receipt.kind === 'answer') return t('Answer')
  const kind = receipt.kind.trim()
  return kind !== '' ? kind : t('Receipt')
}

interface GroupReceiptSummary {
  denied: boolean
  countLabel: string
  decisionText: string | null
  decisionTitle: string | undefined
  actorText: string
}

function summarizeReceipts(receipts: readonly BotGroupReceipt[], t: Translator): GroupReceiptSummary {
  const denied = receipts.some(receiptIsDenied)
  const allApproval = receipts.every((receipt) => receipt.kind === 'approval')
  const allAnswer = receipts.every((receipt) => receipt.kind === 'answer')
  const countLabel = allApproval
    ? t('{count} approvals', { count: receipts.length })
    : allAnswer
      ? t('{count} answers', { count: receipts.length })
      : t('{count} receipts', { count: receipts.length })
  const decisions = uniqueNonEmpty(receipts.map((receipt) => receipt.decision))
  let decisionText: string | null = null
  let decisionTitle: string | undefined
  if (decisions.length === 1) {
    decisionText = decisions[0] ?? null
    decisionTitle = decisions[0]
  } else if (decisions.length > 1) {
    decisionText = t('{count} decisions', { count: decisions.length })
    decisionTitle = decisions.join(' · ')
  }
  const actorText = uniqueNonEmpty(receipts.map((receipt) => receipt.actor)).join(', ')
  return { denied, countLabel, decisionText, decisionTitle, actorText }
}

function ReceiptIcon({ denied }: { denied: boolean }) {
  return (
    <span
      className={denied ? 'chat-receipt-icon-error group-receipt-icon' : 'group-receipt-icon'}
      aria-hidden="true"
    >
      {denied ? '×' : '✓'}
    </span>
  )
}

function GroupReceiptLine({ receipt, compact }: {
  receipt: BotGroupReceipt
  compact: boolean
}) {
  const t = useT()
  const denied = receiptIsDenied(receipt)
  const kindLabel = receiptKindLabel(receipt, t)
  if (compact) {
    return (
      <div
        className="chat-receipt group-receipt is-compact"
        data-receipt-id={receipt.id}
        data-tone={denied ? 'error' : 'success'}
      >
        <ReceiptIcon denied={denied} />
        <span className="group-receipt-kind">{kindLabel}</span>
        {receipt.detail !== '' ? (
          <>
            <span className="group-receipt-sep" aria-hidden="true">·</span>
            <span className="group-receipt-detail min-w-0 truncate" title={receipt.detail}>
              {receipt.detail}
            </span>
          </>
        ) : null}
        {receipt.decision !== '' ? (
          <>
            <span className="group-receipt-sep" aria-hidden="true">·</span>
            <span className="group-receipt-decision min-w-0 truncate" title={receipt.decision}>
              {receipt.decision}
            </span>
          </>
        ) : null}
        {receipt.actor !== '' ? <span className="chat-receipt-by">{receipt.actor}</span> : null}
      </div>
    )
  }
  return (
    <div
      className="chat-receipt group-receipt is-detail"
      data-receipt-id={receipt.id}
      data-tone={denied ? 'error' : 'success'}
    >
      <ReceiptIcon denied={denied} />
      <span className="group-receipt-body">
        <span className="group-receipt-kind">{kindLabel}</span>
        {receipt.detail !== '' ? (
          <>
            <span className="group-receipt-sep" aria-hidden="true">·</span>
            <span className="group-receipt-detail" title={receipt.detail}>{receipt.detail}</span>
          </>
        ) : null}
        {receipt.decision !== '' ? (
          <>
            <span className="group-receipt-sep" aria-hidden="true">·</span>
            <span className="group-receipt-decision" title={receipt.decision}>{receipt.decision}</span>
          </>
        ) : null}
      </span>
      {receipt.actor !== '' ? <span className="chat-receipt-by">{receipt.actor}</span> : null}
    </div>
  )
}

/**
 * Compact receipt area for processed approvals/questions. Lives inside its
 * member reply card (or a fallback post block) and stays collapsed when a turn
 * has more than one receipt.
 */
export function GroupReceipts({ receipts }: { receipts: readonly BotGroupReceipt[] }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (receipts.length === 0) return null
  const label = t('Request receipts')
  if (receipts.length === 1) {
    return (
      <div className="group-receipts" role="group" aria-label={label} data-group-receipts="">
        <GroupReceiptLine receipt={receipts[0]!} compact />
      </div>
    )
  }
  const summary = summarizeReceipts(receipts, t)
  return (
    <div className="group-receipts" role="group" aria-label={label} data-group-receipts="">
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        className="group-receipt-disclosure"
        summaryClassName="group-receipt-summary"
        summary={(
          <span
            className="chat-receipt group-receipt group-receipt-summary-line"
            data-tone={summary.denied ? 'error' : 'success'}
          >
            <ReceiptIcon denied={summary.denied} />
            <span className="group-receipt-kind">{summary.countLabel}</span>
            {summary.decisionText !== null ? (
              <>
                <span className="group-receipt-sep" aria-hidden="true">·</span>
                <span
                  className="group-receipt-decision min-w-0 truncate"
                  title={summary.decisionTitle}
                >
                  {summary.decisionText}
                </span>
              </>
            ) : null}
            {summary.actorText !== '' ? (
              <span className="chat-receipt-by">{summary.actorText}</span>
            ) : null}
          </span>
        )}
      >
        <div className="group-receipt-list">
          {receipts.map((receipt) => (
            <GroupReceiptLine key={receipt.id} receipt={receipt} compact={false} />
          ))}
        </div>
      </ChatDisclosure>
    </div>
  )
}
