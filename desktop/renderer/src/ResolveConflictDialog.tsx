import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { resolveConflict } from '@shared/client/api/scm'
import { Alert, Button, Dialog } from '@shared/ui'

interface ResolveConflictDialogProps {
  open: boolean
  hostId: string | null
  worktreeId: string | null
  path: string | null
  onClose: () => void
  onOpenFile: (path: string) => void
  onResolved: () => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function ResolveConflictDialog({
  open,
  hostId,
  worktreeId,
  path,
  onClose,
  onOpenFile,
  onResolved,
}: ResolveConflictDialogProps) {
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setResolving(false)
    setError(null)
  }, [open, path])

  function close(): void {
    if (!resolving) onClose()
  }

  async function confirm(): Promise<void> {
    if (!hostId || !worktreeId || !path || resolving) return
    setResolving(true)
    setError(null)
    try {
      await resolveConflict(hostId, worktreeId, path)
      onResolved()
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The file could not be marked resolved.'))
    } finally {
      setResolving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="Resolve conflict"
      description={path ?? ''}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={resolving}>Cancel</Button>
          <Button
            type="default"
            disabled={resolving || !path}
            onClick={() => {
              if (path) onOpenFile(path)
              onClose()
            }}
          >
            Open in editor
          </Button>
          <Button type="primary" loading={resolving} onClick={() => void confirm()} disabled={!path}>
            Mark resolved
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[11.5px] leading-5 text-muted">
        <p>
          Edit the file, remove the conflict markers, and save it. Then mark it
          resolved to stage the file.
        </p>
        <p>Marking resolved does not check whether markers still exist.</p>
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
