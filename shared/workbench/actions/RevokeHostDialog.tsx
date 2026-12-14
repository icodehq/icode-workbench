import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { revokeHost } from '@shared/client/api/hosts'
import type { Host } from '@shared/client/types/host'
import { Alert, Button, Dialog } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface RevokeHostDialogProps {
  open: boolean
  host: Host
  onClose: () => void
  onRevoked: () => void
}

export function RevokeHostDialog({
  open,
  host,
  onClose,
  onRevoked,
}: RevokeHostDialogProps) {
  const t = useT()

  const [revoking, setRevoking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setRevoking(false)
    setError(null)
  }, [open])

  function close(): void {
    if (revoking) return
    onClose()
  }

  async function confirm(): Promise<void> {
    if (revoking) return
    setRevoking(true)
    setError(null)
    try {
      await revokeHost(host.id)
      onRevoked()
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t(t('The host could not be revoked.')))
    } finally {
      setRevoking(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={`Revoke ${host.name}?`}
      description={t('This removes the host and its repositories, worktrees, and sessions from iCode. The host machine itself is not modified.')}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={revoking}>{t('Cancel')}</Button>
          <Button tone="danger" loading={revoking} onClick={() => void confirm()}>
            Revoke host
          </Button>
        </>
      )}
    >
      <div className="space-y-2 text-[11.5px] leading-relaxed text-muted">
        <p>
          Any open terminals for this host will close. You will need a new enrollment token
          to connect it again.
        </p>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </Dialog>
  )
}
