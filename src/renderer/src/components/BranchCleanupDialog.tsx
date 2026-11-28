import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { BranchCleanupPrompt } from '../state/workspace'
import { useT } from '../i18n/use-i18n'
import { ConfirmDialog } from './ui/ConfirmDialog'

type Props = {
  prompt: BranchCleanupPrompt
  busy: boolean
  onClose: () => void
  onConfirm: (confirmBranch: string) => Promise<void>
}

/**
 * Branch deletion is separate from worktree removal. Unmerged commits require
 * the exact branch name, never a boolean acknowledgement.
 */
export default function BranchCleanupDialog({
  prompt,
  busy,
  onClose,
  onConfirm
}: Props): React.JSX.Element {
  const t = useT()
  const [typed, setTyped] = useState('')

  useEffect(() => {
    setTyped('')
  }, [prompt.branch])

  return (
    <ConfirmDialog
      label={t('scm.branchDelete.aria')}
      testId="branch-cleanup-dialog"
      title={t('scm.branchDelete.title')}
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={onClose}
      closeOnEscape={!busy}
      cancel={{ label: t('scm.branchDelete.keep'), autoFocus: false }}
      confirm={{
        label: t('scm.branchDelete.delete'),
        variant: 'destructive',
        busy,
        disabled: typed.trim() !== prompt.branch,
        onClick: () => void onConfirm(prompt.branch),
        testId: 'branch-confirm-delete'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('scm.branchDelete.body', {
          branch: prompt.branch,
          commits: prompt.commits
        })}
      </p>
      <input
        className="mt-3 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-[12px] outline-none focus:border-destructive"
        value={typed}
        autoFocus
        onChange={(event) => setTyped(event.target.value)}
        placeholder={prompt.branch}
        spellCheck={false}
        data-testid="branch-confirm-input"
      />
    </ConfirmDialog>
  )
}
