import { Alert, Button, Dialog } from '@shared/ui'
import type { BotEntry } from './use-bot-directory'
import { useT } from './i18n'

export interface DeleteBotDialogProps {
  entry: BotEntry | null
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
}

export function DeleteBotDialog({ entry, busy, error, onClose, onConfirm }: DeleteBotDialogProps) {
  const t = useT()
  const open = entry !== null
  return (
    <Dialog
      open={open}
      title={t('Delete bot?')}
      description={entry === null
        ? undefined
        : t('This removes {name} from {host}.', {
            name: entry.bot.name,
            host: entry.host.name,
          })}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
          <Button tone="danger" loading={busy} onClick={onConfirm}>{t('Delete bot')}</Button>
        </>
      )}
    >
      {entry === null ? null : (
        <div className="space-y-3">
          <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            <span className="font-mono text-[10.5px] text-ink">{entry.bot.name}</span>
            {' '}
            {entry.bot.workspaceManaged
              ? t('gets removed with its workspace at {path}.', { path: entry.bot.workspacePath })
              : t('gets removed. Its folder at {path} is kept because you chose it.', { path: entry.bot.workspacePath })}
            {' '}
            {t('Live chat and worker processes are stopped first; project worktrees and sessions are not touched.')}
          </div>
          <p className="text-[11px] text-muted">{t('This cannot be undone.')}</p>
          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        </div>
      )}
    </Dialog>
  )
}
