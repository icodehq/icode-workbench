import type { Session } from '@shared/client/types/session'
import type { SessionTranslate } from '@shared/session/session-status'
import { HarnessAvatar } from '@shared/workbench/harness-avatar'

export function ChatEmpty({
  session,
  translate,
}: {
  session: Session | null
  translate: SessionTranslate
}) {
  return (
    <div className="chat-empty">
      <HarnessAvatar harness={session?.harness ?? ''} size={34} className="chat-empty-mark" />
      <h2>{translate('What are we building?')}</h2>
      <p>{translate('Ask the agent to inspect, edit, or test this worktree.')}</p>
    </div>
  )
}
