import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { SessionSummary } from '../../../shared/schemas/ipc'
import { useT, useTp } from '../i18n/use-i18n'
import { ConfirmDialog } from './ui/ConfirmDialog'

type Props = {
  session: SessionSummary
  /** Open Files tabs with unsaved text for this session. */
  unsavedCount?: number
  /** Another session still runs in the same worktree. */
  sharedWorktree?: boolean
  onClose: () => void
  onConfirm: (deleteBranch: boolean) => void
}

/**
 * Remove is the one user-facing way to end a session.
 *
 * A live process is stopped first and the worktree is checked before deletion,
 * but those are implementation details. The normal dialog says only what the
 * user loses and what iCode protects; the exceptional dirty/unmerged state is
 * explained by the cleanup dialog after the attempt.
 */
export default function RemoveSessionDialog({
  session,
  unsavedCount = 0,
  sharedWorktree = false,
  onClose,
  onConfirm
}: Props): React.JSX.Element {
  const t = useT()
  const tp = useTp()
  const [deleteBranch, setDeleteBranch] = useState(false)
  const branch = session.worktree?.branch ?? null
  // A shared checkout is not this session's to delete; the backend refuses it.
  const canDeleteBranch = !sharedWorktree && branch !== null
  const willDeleteBranch = canDeleteBranch && deleteBranch
  return (
    <ConfirmDialog
      label={t('session.remove.confirm')}
      testId="remove-session-dialog"
      title={t('session.remove.title')}
      icon={Trash2}
      iconClassName="text-destructive"
      onClose={onClose}
      cancel={{ testId: 'remove-session-cancel' }}
      confirm={{
        label: t('session.remove.confirm'),
        variant: 'destructive',
        onClick: () => onConfirm(willDeleteBranch),
        testId: 'remove-session-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {sharedWorktree
          ? t('session.remove.bodyShared', {
              title: session.title,
              branch: session.worktree?.branch ?? ''
            })
          : willDeleteBranch
            ? t('session.remove.bodyDeleteBranch', {
                title: session.title,
                branch: branch ?? ''
              })
            : t('session.remove.body', { title: session.title })}
      </p>
      {unsavedCount > 0 ? (
        <p
          className="mt-2 rounded border border-signal/40 bg-signal-weak px-2 py-1.5 text-[11px] leading-relaxed text-signal"
          data-testid="remove-session-unsaved"
        >
          {tp('session.remove.unsaved', unsavedCount)}
        </p>
      ) : null}
      {canDeleteBranch ? (
        <label
          className={`mt-4 flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2.5 transition-colors ${
            willDeleteBranch
              ? 'border-destructive/50 bg-destructive/5'
              : 'border-border hover:bg-muted/40'
          }`}
        >
          <input
            type="checkbox"
            className="mt-0.5 size-3.5 shrink-0 accent-destructive"
            checked={willDeleteBranch}
            onChange={(event) => setDeleteBranch(event.target.checked)}
            data-testid="remove-session-delete-branch"
          />
          <span className="min-w-0">
            <span className="block text-[12px] font-medium">
              {t('session.remove.deleteBranch', { branch: branch ?? '' })}
            </span>
            <span className="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">
              {t('session.remove.deleteBranchBody')}
            </span>
          </span>
        </label>
      ) : null}
    </ConfirmDialog>
  )
}
