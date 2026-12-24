import type { ChatRow } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

type NoticeRow = Extract<ChatRow, { kind: 'plan' | 'notice' | 'receipt' }>

export function ChatNoticeRow({ row }: { row: NoticeRow }) {
  const translate = useT()
  if (row.kind === 'plan') {
    return (
      <div className="chat-notice chat-notice-info">
        <strong>Plan</strong>
        <span>{row.text}</span>
        {row.steps.length > 0 ? <ul>{row.steps.map((step, index) => <li key={index}>{step}</li>)}</ul> : null}
      </div>
    )
  }
  if (row.kind === 'notice') {
    return (
      <div className={`chat-notice chat-notice-${row.level}`}>
        <strong>{translate(row.title)}</strong>
        {row.message ? <span>{translate(row.message)}</span> : null}
        {row.details ? <details><summary>Details</summary><pre>{row.details}</pre></details> : null}
      </div>
    )
  }
  const error = row.tone === 'error'
  return (
    <div className="chat-receipt" data-tone={row.tone}>
      <span className={error ? 'chat-receipt-icon-error' : undefined}>{error ? '×' : '✓'}</span>
      <span>{row.title}</span><span>·</span><span>{row.answer}</span>
      <span className="chat-receipt-by">{row.by}</span>
    </div>
  )
}
