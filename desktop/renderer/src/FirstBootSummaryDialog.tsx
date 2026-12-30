import { Button, Dialog } from './components/ui'
import type { ContinuityState } from '@shared/client/api/continuity'
import { useT } from './i18n'

export function FirstBootSummaryDialog({
  state,
  busy,
  error,
  onAcknowledge,
}: {
  state: ContinuityState | null
  busy: boolean
  error: string | null
  onAcknowledge: () => void
}) {
  const t = useT()
  const impacted = state?.impacted
  const rows: Array<{ label: string; value: number }> = impacted === undefined
    ? []
    : [
        { label: t('Sessions at migration'), value: impacted.total },
        { label: t('Terminal sessions'), value: impacted.terminals },
        { label: t('Chat sessions'), value: impacted.chats },
        { label: t('Bot chats'), value: impacted.botChats },
        { label: t('Group chat seats'), value: impacted.groupSeats },
      ]
  return (
    <Dialog
      open={state !== null}
      title={t('iCode was upgraded to the continuous runtime')}
      description={state === null
        ? undefined
        : t('This is a one-time migration from {fromVersion} to {toVersion}.', {
            fromVersion: state.fromVersion,
            toVersion: state.toVersion,
          })}
      onClose={() => undefined}
      footer={(
        <Button variant="primary" loading={busy} onClick={onAcknowledge}>
          {t('Got it')}
        </Button>
      )}
    >
      <div className="space-y-3 text-[11.5px] leading-relaxed text-muted">
        <p>
          {t('This first upgrade to the continuous runtime cannot keep sessions that were already running. Future updates keep terminals, chats, approvals, and queued messages running across host and API restarts.')}
        </p>
        {impacted !== undefined && impacted.total > 0 ? (
          <div className="rounded-[8px] border border-line bg-panel px-3 py-2">
            {rows.map((row) => (
              <div key={row.label} className="flex items-center justify-between py-0.5">
                <span>{row.label}</span>
                <span className="font-mono text-ink">{row.value}</span>
              </div>
            ))}
            {impacted.resumableChats > 0 ? (
              <p className="mt-1.5 border-t border-line/60 pt-1.5">
                {t('{count} chat(s) can be resumed from their saved conversation.', {
                  count: impacted.resumableChats,
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {state?.preContinuityBackup !== undefined && state.preContinuityBackup !== '' ? (
          <p className="break-all font-mono text-[10.5px] text-faint">
            {t('Backup: {path}', { path: state.preContinuityBackup })}
          </p>
        ) : null}
        {error !== null ? <p className="text-danger">{error}</p> : null}
      </div>
    </Dialog>
  )
}
