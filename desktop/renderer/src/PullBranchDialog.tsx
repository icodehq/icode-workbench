import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { pullBranch } from '@shared/client/api/scm'
import type { GitUpstreamResult } from '@shared/client/types/scm'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog } from '@shared/ui'

interface PullBranchDialogProps {
  open: boolean
  hostId: string | null
  worktree: Worktree | null
  upstream: string | undefined
  onClose: () => void
  onPulled: (result: GitUpstreamResult) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function PullBranchDialog({
  open,
  hostId,
  worktree,
  upstream,
  onClose,
  onPulled,
}: PullBranchDialogProps) {
  const [pulling, setPulling] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPulling(false)
    setError(null)
  }, [open, worktree?.id])

  function close(): void {
    if (!pulling) onClose()
  }

  async function confirm(): Promise<void> {
    if (!hostId || !worktree || pulling) return
    setPulling(true)
    setError(null)
    try {
      const result = await pullBranch(hostId, worktree.id)
      onPulled(result)
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The pull failed.'))
    } finally {
      setPulling(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="Pull branch?"
      description={worktree?.branch ?? ''}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={pulling}>Cancel</Button>
          <Button type="primary" loading={pulling} onClick={() => void confirm()} disabled={!worktree}>
            Pull
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[11.5px] leading-5 text-muted">
        <p>
          Merge upstream{' '}
          <span className="font-mono text-ink">{upstream ?? 'upstream'}</span> into{' '}
          <span className="font-mono text-ink">{worktree?.branch}</span>.
        </p>
        <p>Local changes can conflict. Conflicts are left in the worktree to resolve.</p>
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
