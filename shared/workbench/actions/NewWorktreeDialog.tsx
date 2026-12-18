import { useEffect, useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listBranches, type BranchInfo } from '@shared/client/api/branches'
import { createWorktree } from '@shared/client/api/worktrees'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '@shared/i18n'
import { branchRefValue, defaultBranchRef } from '../branch-refs'
import { BranchRefPicker } from './BranchRefPicker'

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
}: NewWorktreeDialogProps) {
  const t = useT()
  const formId = useId()
  const [branch, setBranch] = useState('')
  const [branches, setBranches] = useState<BranchInfo[]>([])
  const [selectedRef, setSelectedRef] = useState<BranchInfo | null>(null)
  const [refsLoading, setRefsLoading] = useState(false)
  const [refsError, setRefsError] = useState<string | null>(null)
  const [refsReload, setRefsReload] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setBranches([])
    setSelectedRef(null)
    setRefsLoading(true)
    setRefsError(null)
    listBranches(host.id, repo.id, { includeRemotes: true })
      .then((result) => {
        if (cancelled) return
        setBranches(result)
        setSelectedRef(defaultBranchRef(result, repo.defaultBranch || ''))
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setRefsError(
          cause instanceof ApiError ? cause.message : t('Unable to load branches.'),
        )
      })
      .finally(() => {
        if (!cancelled) setRefsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host.id, open, refsReload, repo.defaultBranch, repo.id])

  function reset(): void {
    setBranch('')
    setSelectedRef(null)
    setError(null)
  }

  function close(): void {
    if (saving) return
    reset()
    onClose()
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (saving || refsLoading || selectedRef === null) return
    setSaving(true)
    setError(null)
    try {
      const result = await createWorktree(host.id, repo.id, {
        ...(branch.trim().length > 0 ? { branch: branch.trim() } : {}),
        baseRef: branchRefValue(selectedRef),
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

  const baseHint = refsLoading
    ? t('Loading branches…')
    : refsError !== null
      ? t('Unable to load branches.')
      : selectedRef === null
        ? t('This repository has no branches yet.')
        : selectedRef.local
          ? t('The new worktree branch starts from {ref}.', { ref: selectedRef.name })
          : t(
              'Fetches {ref} before creating. Uses the last fetched commit if the fetch fails.',
              { ref: selectedRef.name },
            )

  const createDisabled = saving
    || refsLoading
    || refsError !== null
    || selectedRef === null

  return (
    <Dialog
      open={open}
      title={t('New worktree')}
      description={`Create an isolated checkout for ${repo.name || repo.path}.`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            loading={saving}
            disabled={createDisabled}
          >
            {t('Create worktree')}
          </Button>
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
          hint={baseHint}
        >
          <BranchRefPicker
            branches={branches}
            value={selectedRef}
            defaultBranch={repo.defaultBranch || ''}
            loading={refsLoading}
            disabled={saving}
            onChange={setSelectedRef}
          />
        </Field>
        {refsError !== null ? (
          <Alert
            type="error"
            showIcon
            message={t('Unable to load branches.')}
            description={refsError}
            action={(
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRefsReload((value) => value + 1)}
              >
                {t('Retry')}
              </Button>
            )}
          />
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
