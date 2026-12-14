import { useEffect, useId, useRef, useState } from 'react'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog, Field, Input, Progress } from '@shared/ui'
import { RepoOperationController, type RepoOperationStatus } from '@shared/workbench/repo-operation-controller'
import { useT } from '@shared/i18n'

export interface RetryPreparationDialogProps {
  open: boolean
  host: Host
  repo: Repo
  onClose: () => void
  onRepositoryChanged: (host: Host, repo: Repo) => void
}

export function RetryPreparationDialog({
  open,
  host,
  repo,
  onClose,
  onRepositoryChanged,
}: RetryPreparationDialogProps) {
  const t = useT()
  const formId = useId()
  const [identityName, setIdentityName] = useState('')
  const [identityEmail, setIdentityEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [operation, setOperation] = useState<RepoOperationStatus | null>(null)
  const controllerRef = useRef<RepoOperationController | null>(null)
  const startedRef = useRef(false)

  function disposeController(): void {
    controllerRef.current?.dispose()
    controllerRef.current = null
  }

  useEffect(() => () => {
    controllerRef.current?.dispose()
    controllerRef.current = null
  }, [])

  function close(): void {
    disposeController()
    onClose()
  }

  function retry(event: React.FormEvent): void {
    event.preventDefault()
    if (saving) return
    const name = identityName.trim()
    const email = identityEmail.trim()
    setSaving(true)
    setError(null)
    startedRef.current = false
    const controller = new RepoOperationController({
      hostId: host.id,
      onStatus: (status) => {
        setOperation(status)
        if (status.phase === 'running' && status.repository !== null) {
          if (!startedRef.current) {
            startedRef.current = true
            onRepositoryChanged(host, status.repository)
            disposeController()
            onClose()
          }
          return
        }
        if (status.phase === 'failed' || status.phase === 'error' || status.phase === 'closed') {
          setSaving(false)
          if (status.message !== null) setError(status.message)
        }
      },
    })
    controllerRef.current = controller
    controller.start({
      operation: 'retry',
      repoId: repo.id,
      ...(name.length > 0 && email.length > 0 ? { identity: { name, email } } : {}),
    })
  }

  const identityMismatch = (identityName.trim().length === 0) !== (identityEmail.trim().length === 0)

  return (
    <Dialog
      open={open}
      title={t('Retry preparation')}
      description={`${repo.name} · ${repo.path}`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            loading={saving}
            disabled={saving || identityMismatch}
          >
            Retry preparation
          </Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={retry}>
        <Alert
          type="warning"
          showIcon
          message={t('The repository is registered, but its first commit did not finish.')}
          description={repo.preparation?.error ?? repo.preparation?.detail ?? undefined}
        />
        <p className="text-[10.5px] leading-relaxed text-muted">
          If Git still has no author identity, enter one for this repository. Leave both fields
          blank to use the host's existing Git identity.
        </p>
        <Field label={t('Author name')}>
          <Input
            size="small"
            value={identityName}
            onChange={(event) => setIdentityName(event.target.value)}
            disabled={saving}
          />
        </Field>
        <Field label={t('Author email')}>
          <Input
            size="small"
            value={identityEmail}
            onChange={(event) => setIdentityEmail(event.target.value)}
            disabled={saving}
          />
        </Field>
        {operation !== null && operation.phase === 'connecting' ? (
          <div className="space-y-1.5">
            <p className="text-[10.5px] text-muted">{t('Restarting the preparation…')}</p>
            <Progress label={t('Repository preparation')} />
          </div>
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
