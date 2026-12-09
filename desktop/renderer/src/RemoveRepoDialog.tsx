import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { removeRepo } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog } from '@shared/ui'

interface RemoveRepoDialogProps {
  open: boolean
  host: Host | null
  repo: Repo | null
  onClose: () => void
  onRemoved: () => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function RemoveRepoDialog({ open, host, repo, onClose, onRemoved }: RemoveRepoDialogProps) {
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setRemoving(false)
    setError(null)
  }, [open, repo?.id])

  function close(): void {
    if (!removing) onClose()
  }

  async function confirm(): Promise<void> {
    if (!host || !repo || removing) return
    setRemoving(true)
    setError(null)
    try {
      await removeRepo(host.id, repo.id)
      onRemoved()
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The project could not be removed.'))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={repo ? `Remove ${repo.name}?` : 'Remove project?'}
      description={repo ? `${repo.path} · ${host?.name ?? ''}` : ''}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={removing}>Cancel</Button>
          <Button type="primary" danger loading={removing} onClick={() => void confirm()}>
            Remove project
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[11.5px] leading-5 text-muted">
        <p>
          iCode forgets this project and its worktrees. The checkout and its files stay on disk.
        </p>
        <p>Sessions must be removed first.</p>
        {repo?.preparation?.state === 'preparing' ? (
          <Alert
            type="warning"
            showIcon
            message="Preparation is still running."
            description="Wait for it to finish or fail before removing the project."
          />
        ) : null}
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
