import { memo } from 'react'

import { useLocale, useT } from '@shared/i18n'

import {
  formatChatMessageFullTime,
  formatChatMessageTime,
} from '../../format-chat-time'

/** Memoized: streaming updates re-render transcripts often, while timestamps rarely change. */
export const ChatMessageTimestamp = memo(function ChatMessageTimestamp({
  timestamp,
  focusable = false,
  now,
  className,
}: {
  timestamp?: number
  /** User message metadata is reachable by keyboard; assistant controls are not. */
  focusable?: boolean
  now?: Date
  className?: string
}) {
  const translate = useT()
  const locale = useLocale()
  if (timestamp === undefined || !Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return null
  const label = formatChatMessageTime(date, locale, now ?? new Date(), (time) =>
    translate('Yesterday {time}', { time }))
  const full = formatChatMessageFullTime(date, locale)
  return (
    <time
      dateTime={date.toISOString()}
      aria-label={full}
      title={full}
      tabIndex={focusable ? 0 : undefined}
      className={`chat-message-time${className === undefined ? '' : ' ' + className}`}
    >
      {label}
    </time>
  )
})
