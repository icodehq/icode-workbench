import type { ChatContextUsageView } from '@shared/chat/view-model'
import { formatCompactTokens } from '@shared/chat/subagents'
import type { SessionTranslate } from '@shared/session/session-status'

export function ChatContextUsageRing({
  usage,
  translate,
}: {
  usage: ChatContextUsageView | null
  translate: SessionTranslate
}) {
  if (usage === null) return null
  const percent = Math.round(usage.percent)
  const used = formatCompactTokens(usage.usedTokens)
  const window = formatCompactTokens(usage.windowTokens)
  const label = translate('Context {percent}% used · {used} / {window} tokens', {
    percent,
    used,
    window,
  })
  const offset = Math.max(0, Math.min(100, 100 - usage.percent))
  return (
    <span
      className="chat-context-usage"
      title={label}
      aria-label={label}
      role="img"
      data-chat-context-usage={usage.percent.toFixed(1)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle className="chat-context-track" cx="8" cy="8" r="5.5" />
        <circle
          className="chat-context-fill"
          cx="8"
          cy="8"
          r="5.5"
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset={String(offset)}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span className="chat-context-usage-label">{percent}%</span>
    </span>
  )
}
