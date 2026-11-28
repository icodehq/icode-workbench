import { AlertTriangle, GitBranch, Trash2 } from 'lucide-react'
import type {
  OrphanedHostSession,
  OwnedBranchSummary,
  RepositorySummary
} from '../../../../shared/schemas/ipc'
import { useT, useTp } from '../../i18n/use-i18n'
import Dialog, { DialogFooter, DialogHeader } from '../ui/Dialog'
import { Button } from '../ui/Button'

type Props = {
  repo: RepositorySummary
  branches: OwnedBranchSummary[]
  orphans: OrphanedHostSession[]
  onRemoveBranch: (branch: string) => void
  onClose: () => void
}

/**
 * Retained branches and terminals left behind by an earlier host. These used to
 * live in the project-local Sessions list; the sidebar owns session navigation
 * now, so maintenance moved into this focused dialog.
 */
export default function ProjectMaintenanceDialog({
  repo,
  branches,
  orphans,
  onRemoveBranch,
  onClose
}: Props): React.JSX.Element {
  const t = useT()
  const tp = useTp()

  const repoBranches = branches.filter((branch) => branch.repoId === repo.id)

  return (
    <Dialog
      label={t('sidebar.maintenance')}
      testId="project-maintenance-dialog"
      size="lg"
      onClose={onClose}
    >
      <DialogHeader
        eyebrow={t('sidebar.maintenance')}
        title={repo.displayName}
        onClose={onClose}
      />

      <section className="mt-4">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <GitBranch size={12} />
          {t('sessionsList.retainedBranches')}
        </div>
        {repoBranches.length === 0 ? (
          <p className="mt-2 text-[11px] text-muted-foreground">{t('sessionsList.noRetainedBranches')}</p>
        ) : (
          <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-border">
            {repoBranches.map((branch) => (
              <li
                key={branch.branch}
                className="flex items-center gap-1 border-b border-border px-2 py-1.5 last:border-b-0"
                data-testid={`retained-branch-${branch.branch}`}
                data-branch-exists={String(branch.exists)}
                data-branch-unmerged={branch.unmergedCommits ?? 'unknown'}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
                  {branch.branch}
                  {branch.unmergedCommits !== null && branch.unmergedCommits > 0
                    ? ` · ${t('sessionsList.unmerged', { count: branch.unmergedCommits })}`
                    : ''}
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-40"
                  onClick={() => onRemoveBranch(branch.branch)}
                  disabled={!branch.exists || branch.worktreePath !== null}
                  title={
                    branch.worktreePath !== null
                      ? t('sessionsList.worktreeInUse')
                      : branch.exists
                        ? t('sessionsList.deleteBranch', { branch: branch.branch })
                        : t('sessionsList.branchGone')
                  }
                  aria-label={t('sessionsList.deleteBranch', { branch: branch.branch })}
                >
                  <Trash2 size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {orphans.length > 0 ? (
        <section className="mt-4 rounded-md border border-signal-line bg-signal-weak px-3 py-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-signal">
            <AlertTriangle size={12} />
            {tp('sessionsList.orphans', orphans.length)}
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-signal opacity-80">
            {t('sessionsList.orphansBody')}
          </p>
          <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">
            {orphans.map((orphan) => (
              <li
                key={orphan.sessionId}
                className="truncate font-mono text-[9px] text-signal opacity-80"
                title={`${orphan.command} in ${orphan.cwd}`}
              >
                {orphan.command} · pid {orphan.ptyPid}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t('common.close')}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
