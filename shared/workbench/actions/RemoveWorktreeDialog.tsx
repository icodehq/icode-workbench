import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { previewWorktreeRemoval, removeWorktree } from '@shared/client/api/worktrees'
import type { Worktree, WorktreeRemovalPreview } from '@shared/client/types/worktree'
import { Alert, Button, Checkbox, Dialog } from '@shared/ui'
import { useT } from '@shared/i18n'

export type RemoveWorktreeTarget = Pick<Worktree, 'id' | 'path' | 'branch'>

export interface RemoveWorktreeDialogProps {
  open: boolean
  hostId: string
  /** Repository label shown in the default description. */
  repoLabel: string
  worktree: RemoveWorktreeTarget
  onClose: () => void
  onRemoved: (branchDeleteError?: string) => void
  /** Overrides the worktree removal request (Bot worker cleanup). */
  confirmRemoval?: (deleteBranch: boolean) => Promise<string | undefined>
  /** Overrides the dialog error copy for confirm failures. */
  describeError?: (cause: unknown) => string
  title?: string
  description?: string
  confirmLabel?: string
}

export function RemoveWorktreeDialog({
  open,
  hostId,
  repoLabel,
  worktree,
  onClose,
  onRemoved,
  confirmRemoval,
  describeError,
  title,
  description,
  confirmLabel,
}: RemoveWorktreeDialogProps) {
  const t = useT()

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
    previewWorktreeRemoval(hostId, worktree.id)
      .then((result) => {
        if (cancelled) return
        setPreview(result)
        if (!result.branchExists) setDeleteBranch(false)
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
  }, [hostId, open, t, worktree.id])

  function close(): void {
    if (removing) return
    onClose()
  }

  async function confirm(): Promise<void> {
    if (removing || loading || preview === null) return
    setRemoving(true)
    setError(null)
    try {
      const branchDeleteError = confirmRemoval !== undefined
        ? await confirmRemoval(preview.branchExists ? deleteBranch : false)
        : (await removeWorktree(hostId, worktree.id,
          preview.branchExists ? deleteBranch : false, true)).result.branchDeleteError
      onRemoved(branchDeleteError)
      onClose()
    } catch (cause) {
      const fallback = t('The worktree could not be removed.')
      setError(describeError !== undefined
        ? describeError(cause)
        : cause instanceof ApiError ? cause.message : fallback)
    } finally {
      setRemoving(false)
    }
  }

  const pathMissing = preview !== null && !preview.pathExists
  const branchMissing = preview !== null && !preview.branchExists
  const dirty = preview?.dirtyFiles ?? 0
  const dirtyLabel = pathMissing
    ? '—'
    : preview?.dirtyExact === false ? `at least ${dirty}` : String(dirty)
  const unmerged = preview?.unmergedCommits ?? 0

  return (
    <Dialog
      open={open}
      title={title ?? t('Remove worktree')}
      description={description ?? `${worktree.branch || worktree.path} · ${repoLabel}`}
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
            {confirmLabel ?? t('Remove worktree')}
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
              <span className="truncate text-right text-ink">{preview.branch || t('Detached')}</span>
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
        {preview !== null && !preview.pathExists ? (
          <p className="text-[11px] leading-relaxed text-muted">
            {t('The worktree folder is missing on disk. Removing clears iCode’s record and prunes stale Git metadata.')}
          </p>
        ) : null}
        {preview !== null && preview.sessionCount > 0 ? (
          <p className="text-[11px] leading-relaxed text-warning">
            {t('Removing the worktree also deletes its sessions. Running sessions are stopped first.')}
          </p>
        ) : null}
        {!pathMissing ? (
          <p className="text-[11px] leading-relaxed text-muted">
            {t('Removing the worktree deletes its checkout. It does not remove the repository.')}
          </p>
        ) : null}
        <Checkbox
          checked={deleteBranch}
          onChange={(event) => setDeleteBranch(event.target.checked)}
          disabled={loading || removing || branchMissing}
        >
          {branchMissing ? t('Branch no longer exists') : t('Delete the branch too')}
        </Checkbox>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
