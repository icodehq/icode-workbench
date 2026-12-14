import type { Session } from '@shared/client/types/session'
import type { SessionTranslate } from '@shared/session/session-status'

export function agentInitial(harness: string | undefined): string {
  if (harness === undefined) return 'A'
  return harness === 'claude' ? 'C' : harness === 'codex' ? 'C' : (harness.charAt(0).toUpperCase() || 'A')
}

export function ChatEmpty({
  session,
  translate,
}: {
  session: Session | null
  translate: SessionTranslate
}) {
  return (
    <div className="chat-empty">
      <span className="chat-empty-mark">{agentInitial(session?.harness)}</span>
      <h2>{translate('What are we building?')}</h2>
      <p>{translate('Ask the agent to inspect, edit, or test this worktree.')}</p>
    </div>
  )
}
