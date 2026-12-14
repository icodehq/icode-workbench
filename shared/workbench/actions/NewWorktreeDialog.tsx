import { useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { createWorktree } from '@shared/client/api/worktrees'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface NewWorktreeDialogProps {
  open: boolean
  host: Host
  repo: Repo
  onClose: () => void
  onCreated: (worktree: Worktree) => void
}

export function NewWorktreeDialog({
  open,
  host,
  repo,
  onClose,
  onCreated,
}: NewWorktreeDialogProps) {  const t = useT()

  const formId = useId()
  const [branch, setBranch] = useState('')
  const [baseRef, setBaseRef] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function reset(): void {
    setBranch('')
    setBaseRef('')
    setError(null)
  }

  function close(): void {
    if (saving) return
    reset()
    onClose()
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await createWorktree(host.id, repo.id, {
        ...(branch.trim().length > 0 ? { branch: branch.trim() } : {}),
        ...(baseRef.trim().length > 0 ? { baseRef: baseRef.trim() } : {}),
      })
      reset()
      onCreated(result.worktree)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('The worktree could not be created.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={t('New worktree')}
      description={`Create an isolated checkout for ${repo.name || repo.path}.`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button type="submit" form={formId} loading={saving}>{t('Create worktree')}</Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label={t('Branch')} hint={t('Leave blank to let iCode generate a session branch.')}>
          <Input
            size="small"
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            placeholder={t('Auto-generated')}
            spellCheck={false}
            autoFocus
            disabled={saving}
          />
        </Field>
        <Field
          label={t('Base ref')}
          hint={`Leave blank to use ${repo.defaultBranch || 'the repository default branch'}.`}
        >
          <Input
            size="small"
            value={baseRef}
            onChange={(event) => setBaseRef(event.target.value)}
            placeholder={repo.defaultBranch || 'main'}
            spellCheck={false}
            disabled={saving}
          />
        </Field>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
