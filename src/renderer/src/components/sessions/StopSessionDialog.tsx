import { AlertTriangle } from 'lucide-react'
import { isAgentHarness } from '../../../../shared/domain/harness'
import type { SessionSummary } from '../../../../shared/schemas/ipc'
import { useT } from '../../i18n/use-i18n'
import { ConfirmDialog } from '../ui/ConfirmDialog'

/**
 * Confirmation before a session tab's X kills the process behind it.
 *
 * Closing a tab is not just navigation here: it ends the running agent or
 * terminal. The worktree, branch and open editor buffers stay, and the session
 * remains in the sidebar as stopped so it can be restarted.
 */
export default function StopSessionDialog({
  session,
  onCancel,
  onConfirm
}: {
  session: SessionSummary
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useT()
  const agent = isAgentHarness(session.harness)
  const title = t('session.stop.title', { title: session.title })
  return (
    <ConfirmDialog
      label={title}
      testId="stop-session-dialog"
      title={title}
      icon={AlertTriangle}
      iconClassName="text-destructive"
      onClose={onCancel}
      cancel={{ testId: 'stop-session-cancel' }}
      confirm={{
        label: agent ? t('session.stop.confirmAgent') : t('session.stop.confirmTerminal'),
        variant: 'destructive-soft',
        onClick: onConfirm,
        testId: 'stop-session-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {agent ? t('session.stop.agentBody') : t('session.stop.terminalBody')}
      </p>
    </ConfirmDialog>
  )
}
