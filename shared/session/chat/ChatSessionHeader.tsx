import type { ChatActivityView } from '@shared/chat/view-model'
import type { SessionTranslate } from '@shared/session/session-status'

export function ChatActivityPill({
  activity,
  translate,
}: {
  activity: ChatActivityView
  translate: SessionTranslate
}) {
  const label = translate(activity.labelKey)
  return (
    <span
      className="chat-activity-pill"
      data-chat-session-activity={activity.state}
      data-tone={activity.state}
      data-attention={activity.attentionKind ?? undefined}
      role="status"
      aria-label={`${translate('Session status')}: ${label}`}
    >
      <span className="chat-activity-dot" aria-hidden="true" />
      <span className="chat-activity-label">{label}</span>
    </span>
  )
}

/** Shared Session header for Worktree Chat and Bot Chat; container chrome stays outside. */
export function ChatSessionHeader({
  title,
  activity,
  translate,
}: {
  title: string
  activity: ChatActivityView
  translate: SessionTranslate
}) {
  const note = activity.noteKey === null
    ? null
    : translate(activity.noteKey, activity.noteVars)
  return (
    <header className="chat-session-header" data-chat-session-header="">
      <div className="chat-session-header-main">
        <span className="chat-session-title" title={title}>{title}</span>
        <ChatActivityPill activity={activity} translate={translate} />
        {note !== null && note !== '' ? (
          <span className="chat-activity-note" data-chat-activity-note="">{note}</span>
        ) : null}
      </div>
    </header>
  )
}
