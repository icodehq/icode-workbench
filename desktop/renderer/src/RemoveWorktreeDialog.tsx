import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { previewWorktreeRemoval, removeWorktree } from '@shared/client/api/worktrees'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree, WorktreeRemovalPreview } from '@shared/client/types/worktree'
import { Alert, Button, Checkbox, Dialog } from '@shared/ui'

interface RemoveWorktreeDialogProps {
  open: boolean
  host: Host | null
  repo: Repo | null
  worktree: Worktree | null
  onClose: () => void
  onRemoved: (branchDeleteError?: string) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function RemoveWorktreeDialog({
  open,
  host,
  repo,
  worktree,
  onClose,
  onRemoved,
}: RemoveWorktreeDialogProps) {
  const [preview, setPreview] = useState<WorktreeRemovalPreview | null>(null)
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [loading, setLoading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !host || !worktree) return
    let alive = true
    setPreview(null)
    setDeleteBranch(false)
    setError(null)
    setLoading(true)
    previewWorktreeRemoval(host.id, worktree.id)
      .then((result) => {
        if (alive) setPreview(result)
      })
      .catch((cause) => {
        if (alive) setError(errorText(cause, 'The removal preview could not be loaded.'))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [host?.id, open, worktree?.id])

  function close(): void {
    if (!removing) onClose()
  }

  async function confirm(): Promise<void> {
    if (!host || !worktree || removing || preview === null) return
    setRemoving(true)
    setError(null)
    try {
      const result = await removeWorktree(host.id, worktree.id, deleteBranch)
      onRemoved(result.result.branchDeleteError)
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The worktree could not be removed.'))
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
      title="Remove worktree?"
      description={worktree ? `${worktree.branch || worktree.path} · ${repo?.name ?? ''}` : ''}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={removing}>Cancel</Button>
          <Button
            type="primary"
            danger
            loading={removing}
            disabled={loading || preview === null}
            onClick={() => void confirm()}
          >
            Remove worktree
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {loading ? <p className="text-[11.5px] text-muted">Checking the worktree…</p> : null}
        {preview ? (
          <div className="space-y-1.5 rounded-md border border-line bg-panel-raised px-3 py-2 text-[11px]">
            <div className="flex justify-between gap-3">
              <span className="text-faint">Path</span>
              <span className="min-w-0 truncate text-right text-muted" title={worktree?.path}>{worktree?.path}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-faint">Branch</span>
              <span className="truncate text-right">{preview.branch || 'Detached'}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-faint">Uncommitted files</span>
              <span>{dirtyLabel}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-faint">Unmerged commits</span>
              <span>{unmerged}</span>
            </div>
          </div>
        ) : null}
        {dirty > 0 ? (
          <Alert
            type="warning"
            showIcon
            message="Uncommitted changes will be discarded."
            description="Commit or discard them first if you need them."
          />
        ) : null}
        {unmerged > 0 ? (
          <Alert
            type="warning"
            showIcon
            message={`${unmerged} commit${unmerged === 1 ? ' is' : 's are'} not merged into the base branch.`}
            description="Removing the worktree keeps the branch unless you delete it below."
          />
        ) : null}
        <p className="text-[11px] leading-5 text-muted">
          The checkout is deleted. Sessions in this worktree must be removed first.
        </p>
        <Checkbox
          checked={deleteBranch}
          onChange={(event) => setDeleteBranch(event.target.checked)}
          disabled={loading || removing}
        >
          Delete the branch too
        </Checkbox>
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
