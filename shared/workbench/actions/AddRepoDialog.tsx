import { useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { createRepo } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface AddRepoDialogProps {
  open: boolean
  host: Host
  onClose: () => void
  onCreated: (repo: Repo) => void
}

export function AddRepoDialog({ open, host, onClose, onCreated }: AddRepoDialogProps) {
  const t = useT()
  const formId = useId()
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function reset(): void {
    setPath('')
    setName('')
    setDefaultBranch('')
    setError(null)
  }

  function close(): void {
    if (saving) return
    reset()
    onClose()
  }

  function finish(repo: Repo): void {
    reset()
    onCreated(repo)
    onClose()
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const trimmedPath = path.trim()
    if (trimmedPath.length === 0) {
      setError(t('Enter the absolute path of the repository on the host.'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await createRepo(host.id, {
        path: trimmedPath,
        ...(name.trim().length > 0 ? { name: name.trim() } : {}),
        ...(defaultBranch.trim().length > 0 ? { defaultBranch: defaultBranch.trim() } : {}),
      })
      finish(result.repo)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('The repository could not be added.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={t('Add repository')}
      description={`Register an existing Git checkout on ${host.name}.`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button type="submit" form={formId} loading={saving}>{t('Add repository')}</Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field
          label={t('Path')}
          required
          hint={`Absolute path on ${host.name}; the server has no folder picker.`}
        >
          <Input
            size="small"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder="/home/you/src/project"
            spellCheck={false}
            autoFocus
            disabled={saving}
          />
        </Field>
        <Field label={t('Name')} hint={t('Optional display name.')}>
          <Input
            size="small"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Project"
            disabled={saving}
          />
        </Field>
        <Field label={t('Default branch')} hint={t("Optional; the repository's own default is used otherwise.")}>
          <Input
            size="small"
            value={defaultBranch}
            onChange={(event) => setDefaultBranch(event.target.value)}
            placeholder="main"
            spellCheck={false}
            disabled={saving}
          />
        </Field>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
