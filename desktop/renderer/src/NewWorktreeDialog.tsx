import { useEffect, useId, useState, type FormEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import { createWorktree } from '@shared/client/api/worktrees'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'

interface NewWorktreeDialogProps {
  open: boolean
  host: Host | null
  repo: Repo | null
  onClose: () => void
  onCreated: (worktree: Worktree) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function NewWorktreeDialog({
  open,
  host,
  repo,
  onClose,
  onCreated,
}: NewWorktreeDialogProps) {
  const formId = useId()
  const [branch, setBranch] = useState('')
  const [baseRef, setBaseRef] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setBranch('')
    setBaseRef('')
    setSaving(false)
    setError(null)
  }, [open])

  function close(): void {
    if (saving) return
    onClose()
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!host || !repo || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await createWorktree(host.id, repo.id, {
        ...(branch.trim().length > 0 ? { branch: branch.trim() } : {}),
        ...(baseRef.trim().length > 0 ? { baseRef: baseRef.trim() } : {}),
      })
      onCreated(result.worktree)
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The worktree could not be created.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="New worktree"
      description={repo ? `Create an isolated checkout for ${repo.name}.` : 'Select a project first.'}
      onClose={close}
      footer={
        <>
          <Button type="text" onClick={close} disabled={saving}>Cancel</Button>
          <Button htmlType="submit" form={formId} loading={saving} disabled={!host || !repo || saving}>
            Create worktree
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label="Branch" hint="Optional. Leave blank to generate a branch name.">
          <Input
            size="small"
            value={branch}
            onChange={(event) => setBranch(event.target.value)}
            placeholder="feat/sidebar-overflow"
            spellCheck={false}
            autoFocus
            maxLength={200}
            disabled={saving}
          />
        </Field>
        <Field
          label="Base ref"
          hint={`Optional. Defaults to ${repo?.defaultBranch || 'the repository default branch'}.`}
        >
          <Input
            size="small"
            value={baseRef}
            onChange={(event) => setBaseRef(event.target.value)}
            placeholder={repo?.defaultBranch || 'main'}
            spellCheck={false}
            maxLength={200}
            disabled={saving}
          />
        </Field>
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
