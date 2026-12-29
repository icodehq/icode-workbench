import type { ChatCompactionRowData } from '@shared/chat/projection'
import { useT } from '@shared/i18n'

export function ChatCompactionRow({ row }: { row: ChatCompactionRowData }) {
  const translate = useT()
  const label = translate(row.title)
  const sizes = row.sizes === undefined ? null : translate(row.sizes)
  const ariaLabel = sizes === null ? label : `${label} · ${sizes}`
  return (
    <div
      className="chat-compaction-row"
      role="separator"
      aria-label={ariaLabel}
      data-compaction-trigger={row.trigger}
    >
      <span className="chat-compaction-rule" aria-hidden="true" />
      <span className="chat-compaction-label">
        <svg
          className="chat-compaction-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
        </svg>
        <span>{label}</span>
        {sizes !== null ? <span className="chat-compaction-sizes">· {sizes}</span> : null}
      </span>
      <span className="chat-compaction-rule rev" aria-hidden="true" />
    </div>
  )
}
