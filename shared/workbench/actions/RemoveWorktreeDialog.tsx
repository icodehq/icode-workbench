import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { previewWorktreeRemoval, removeWorktree } from '@shared/client/api/worktrees'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree, WorktreeRemovalPreview } from '@shared/client/types/worktree'
import { Alert, Button, Checkbox, Dialog } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface RemoveWorktreeDialogProps {
  open: boolean
  host: Host
  repo: Repo
  worktree: Worktree
  onClose: () => void
  onRemoved: (branchDeleteError?: string) => void
}

export function RemoveWorktreeDialog({
  open,
  host,
  repo,
  worktree,
  onClose,
  onRemoved,
}: RemoveWorktreeDialogProps) {  const t = useT()

  const [preview, setPreview] = useState<WorktreeRemovalPreview | null>(null)
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [loading, setLoading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setPreview(null)
    setDeleteBranch(false)
    setError(null)
    setLoading(true)
    previewWorktreeRemoval(host.id, worktree.id)
      .then((result) => {
        if (!cancelled) setPreview(result)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof ApiError ? cause.message : t('The removal preview could not be loaded.'))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host.id, open, worktree.id])

  function close(): void {
    if (removing) return
    onClose()
  }

  async function confirm(): Promise<void> {
    if (removing || loading || preview === null) return
    setRemoving(true)
    setError(null)
    try {
      const result = await removeWorktree(host.id, worktree.id, deleteBranch, true)
      onRemoved(result.result.branchDeleteError)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('The worktree could not be removed.'))
    } finally {
      setRemoving(false)
    }
  }

  const dirty = preview?.dirtyFiles ?? 0
  const dirtyLabel = preview?.dirtyExact === false ? `at least ${dirty}` : String(dirty)
  const unmerged = preview?.unmergedCommits ?? 0

  return (
    <Dialog
      open={open}
      title={t('Remove worktree')}
      description={`${worktree.branch || worktree.path} · ${repo.name || repo.path}`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={removing}>{t('Cancel')}</Button>
          <Button
            tone="danger"
            loading={removing}
            disabled={loading || preview === null}
            onClick={() => void confirm()}
          >
            Remove worktree
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        {loading ? <p className="text-[11.5px] text-muted">{t('Checking the worktree…')}</p> : null}
        {preview !== null ? (
          <div className="space-y-2 rounded-md border border-line bg-canvas px-3 py-2 text-[11px]">
            <div className="flex justify-between gap-3">
              <span className="text-muted">{t('Path')}</span>
              <span className="min-w-0 truncate text-right text-ink" title={worktree.path}>
                {worktree.path}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted">{t('Branch')}</span>
              <span className="truncate text-right text-ink">{preview.branch || 'Detached'}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted">{t('Uncommitted files')}</span>
              <span className="text-ink">{dirtyLabel}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted">{t('Unmerged commits')}</span>
              <span className="text-ink">{unmerged}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-muted">{t('Sessions')}</span>
              <span className="text-ink">{preview.sessionCount}</span>
            </div>
          </div>
        ) : null}
        {preview !== null && preview.sessionCount > 0 ? (
          <p className="text-[11px] leading-relaxed text-warning">
            {t('Removing the worktree also deletes its sessions. Running sessions are stopped first.')}
          </p>
        ) : null}
        <p className="text-[11px] leading-relaxed text-muted">
          Removing the worktree deletes its checkout. It does not remove the repository.
        </p>
        <Checkbox
          checked={deleteBranch}
          onChange={(event) => setDeleteBranch(event.target.checked)}
          disabled={loading || removing}
        >
          Delete the branch too
        </Checkbox>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
