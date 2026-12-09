import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { mergeRef } from '@shared/client/api/scm'
import type { GitIntegrationResult } from '@shared/client/types/scm'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog } from '@shared/ui'

interface MergeWorktreeDialogProps {
  open: boolean
  hostId: string | null
  source: Worktree | null
  target: Worktree | null
  onClose: () => void
  onMerged: (result: GitIntegrationResult) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function MergeWorktreeDialog({
  open,
  hostId,
  source,
  target,
  onClose,
  onMerged,
}: MergeWorktreeDialogProps) {
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setMerging(false)
    setError(null)
  }, [open, source?.id, target?.id])

  function close(): void {
    if (!merging) onClose()
  }

  async function confirm(): Promise<void> {
    if (!hostId || !source || !target || merging) return
    setMerging(true)
    setError(null)
    try {
      const result = await mergeRef(hostId, target.id, source.branch)
      onMerged(result)
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The merge failed.'))
    } finally {
      setMerging(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="Merge branch?"
      description={source && target ? `${source.branch} → ${target.branch}` : ''}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={merging}>Cancel</Button>
          <Button type="primary" loading={merging} onClick={() => void confirm()} disabled={!source || !target}>
            Merge
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[11.5px] leading-5 text-muted">
        <p>
          Committed changes on <span className="font-mono text-ink">{source?.branch}</span> are merged into{' '}
          <span className="font-mono text-ink">{target?.branch}</span> in its checkout.
        </p>
        <p>Uncommitted changes in the source worktree are not included.</p>
        <p>If the merge conflicts, the target worktree is left with conflict markers to resolve.</p>
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
