import { Trash2 } from 'lucide-react'
import type { RepositorySummary } from '../../../shared/schemas/ipc'
import { useT } from '../i18n/use-i18n'
import { ConfirmDialog } from './ui/ConfirmDialog'

type Props = {
  repo: RepositorySummary
  sessionCount: number
  worktreeCount: number
  onClose: () => void
  onConfirm: () => void
}

/**
 * Removing a project stops its sessions and deletes their worktrees, so it
 * must be confirmed. The dialog says what leaves the machine, what is
 * protected, and what stays — the repository folder itself is untouched.
 */
export default function RemoveRepositoryDialog({
  repo,
  sessionCount,
  worktreeCount,
  onClose,
  onConfirm
}: Props): React.JSX.Element {
  const t = useT()

  return (
    <ConfirmDialog
      label={t('projects.remove.title', { name: repo.displayName })}
      testId="remove-repository-dialog"
      title={t('projects.remove.title', { name: repo.displayName })}
      icon={Trash2}
      iconClassName="text-destructive"
      onClose={onClose}
      cancel={{ autoFocus: true, testId: 'remove-repository-cancel' }}
      confirm={{
        label: t('projects.remove.confirm'),
        variant: 'destructive',
        onClick: onConfirm,
        testId: 'confirm-remove-repo'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('projects.remove.body')}
      </p>
      <p
        className="mt-2 font-mono text-[10.5px] text-muted-foreground"
        data-testid="remove-repository-impact"
      >
        {t('projects.remove.impact', { sessions: sessionCount, worktrees: worktreeCount })}
      </p>
      <p className="mt-2 rounded border border-border bg-muted/40 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
        {t('projects.remove.recovery')}
      </p>
    </ConfirmDialog>
  )
}
