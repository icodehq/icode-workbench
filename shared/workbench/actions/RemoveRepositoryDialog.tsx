import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { removeRepo } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface RemoveRepositoryDialogProps {
  open: boolean
  host: Host
  repo: Repo
  onClose: () => void
  onRemoved: (host: Host, repo: Repo) => void
}

export function RemoveRepositoryDialog({
  open,
  host,
  repo,
  onClose,
  onRemoved,
}: RemoveRepositoryDialogProps) {  const t = useT()

  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setRemoving(false)
    setError(null)
  }, [open, repo.id])

  function close(): void {
    if (removing) return
    onClose()
  }

  async function confirm(): Promise<void> {
    if (removing) return
    setRemoving(true)
    setError(null)
    try {
      await removeRepo(host.id, repo.id)
      onRemoved(host, repo)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('The repository could not be removed.'))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={`Remove ${repo.name}?`}
      description={`${repo.path} · ${host.name}`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={removing}>{t('Cancel')}</Button>
          <Button tone="danger" loading={removing} onClick={() => void confirm()}>
            Remove repository
          </Button>
        </>
      )}
    >
      <div className="space-y-2 text-[11.5px] leading-relaxed text-muted">
        <p>
          iCode forgets this repository and its worktrees. The checkout and its files stay on
          disk, and saved repository credentials keep working for Git in that checkout.
        </p>
        <p>
          Sessions must be removed first. Removing the repository also closes its worktree tabs.
        </p>
        {repo.preparation?.state === 'preparing' ? (
          <Alert
            type="warning"
            showIcon
            message={t('The first commit is still running. Wait for it to finish or fail before removing.')}
          />
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
