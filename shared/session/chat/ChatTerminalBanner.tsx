import type { Session } from '@shared/client/types/session'
import {
  SessionActionButtons,
  type SessionStatusAction,
  type SessionStatusLabels,
} from '@shared/session/SessionStatusView'
import type { SessionActionKind, SessionTranslate } from '@shared/session/session-status'

export interface ChatTerminalBannerProps {
  session: Session | null
  terminal: boolean
  isAdmin: boolean
  pendingAction: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  translate: SessionTranslate
  allowRestart?: boolean
  allowRemove?: boolean
  onAction: (action: SessionStatusAction) => void
}

export function ChatTerminalBanner({
  session,
  terminal,
  isAdmin,
  pendingAction,
  labels,
  translate,
  allowRestart = true,
  allowRemove = true,
  onAction,
}: ChatTerminalBannerProps) {
  if (!terminal) return null
  return (
    <div className={`chat-banner ${session?.state === 'failed' ? 'chat-banner-error' : ''}`}>
      <span>{session?.error?.message ?? translate('This chat is not running.')}</span>
      {session ? (
        <SessionActionButtons
          session={session}
          isAdmin={isAdmin}
          pendingAction={pendingAction}
          labels={labels}
          translate={translate}
          allowRestart={allowRestart}
          allowRemove={allowRemove}
          onAction={onAction}
        />
      ) : null}
    </div>
  )
}
