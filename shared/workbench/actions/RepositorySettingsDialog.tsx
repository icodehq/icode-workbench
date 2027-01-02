import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listBranches, type BranchInfo } from '@shared/client/api/branches'
import { updateRepo, type UpdateRepoInput } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '@shared/i18n'
import { CopyIcon, RemoveIcon } from '@shared/workbench/icons'
import { defaultBranchRef } from '../branch-refs'
import { BranchRefPicker } from './BranchRefPicker'
import { RemoveRepositoryDialog } from './RemoveRepositoryDialog'

export interface RepositorySettingsDialogProps {
  open: boolean
  host: Host
  repo: Repo
  onClose: () => void
  onSaved: (repo: Repo) => void
  onRemoved: (host: Host, repo: Repo) => void
}

export function RepositorySettingsDialog({
  open,
  host,
  repo,
  onClose,
  onSaved,
  onRemoved,
}: RepositorySettingsDialogProps) {
  const t = useT()
  const formId = useId()
  const [name, setName] = useState(repo.name)
  const [branches, setBranches] = useState<BranchInfo[]>([])
  const [selectedRef, setSelectedRef] = useState<BranchInfo | null>(null)
  const [branchDirty, setBranchDirty] = useState(false)
  const [refsLoading, setRefsLoading] = useState(false)
  const [refsError, setRefsError] = useState<string | null>(null)
  const [refsReload, setRefsReload] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const removedRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setName(repo.name)
    setError(null)
    setSaving(false)
    setCopied(false)
    setBranchDirty(false)
    setRemoveOpen(false)
    removedRef.current = false
  }, [open, repo.id])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setBranches([])
    setSelectedRef(null)
    setBranchDirty(false)
    setRefsLoading(true)
    setRefsError(null)
    listBranches(host.id, repo.id, { includeRemotes: true })
      .then((result) => {
        if (cancelled) return
        setBranches(result)
        setSelectedRef(defaultBranchRef(result, repo.defaultBranch || ''))
        setBranchDirty(false)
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

  function close(): void {
    if (saving) return
    onClose()
  }

  async function copyPath(): Promise<void> {
    try {
      if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return
      await navigator.clipboard.writeText(repo.path)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard access can be denied; the path stays selectable.
    }
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      setError(t('Repository name is required.'))
      return
    }
    const update: UpdateRepoInput = {}
    if (trimmedName !== repo.name.trim()) update.name = trimmedName
    // Only an explicit picker choice can change the default branch. A resolved
    // display ref (including fallback/missing or remote-normalized defaults)
    // must not be sent implicitly when the user only edits the name.
    if (branchDirty) {
      if (selectedRef === null) {
        setError(t('Choose a default branch.'))
        return
      }
      if (!branches.some((branch) => branch.fullName === selectedRef.fullName)) {
        setError(t('The selected branch does not exist in this repository.'))
        return
      }
      if (selectedRef.name !== repo.defaultBranch.trim()) {
        update.defaultBranch = selectedRef.name
      }
    }
    if (update.name === undefined && update.defaultBranch === undefined) {
      onClose()
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await updateRepo(host.id, repo.id, update)
      if (
        update.defaultBranch !== undefined
        && result.repo.defaultBranch !== update.defaultBranch
      ) {
        setError(t('The host did not apply the default branch change. Upgrade the host and try again.'))
        return
      }
      onSaved(result.repo)
      onClose()
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message)
        if (cause.code === 'branch_not_found') {
          setRefsReload((value) => value + 1)
        }
      } else {
        setError(t('The repository could not be updated.'))
      }
    } finally {
      setSaving(false)
    }
  }

  if (removeOpen) {
    return (
      <RemoveRepositoryDialog
        open
        host={host}
        repo={repo}
        onClose={() => {
          if (removedRef.current) {
            onClose()
            return
          }
          setRemoveOpen(false)
        }}
        onRemoved={(removedHost, removedRepo) => {
          removedRef.current = true
          onRemoved(removedHost, removedRepo)
        }}
      />
    )
  }

  const trimmedDefaultBranch = repo.defaultBranch.trim()
  const defaultBranchMatched = branches.some(
    (branch) => branch.name === trimmedDefaultBranch || branch.fullName === trimmedDefaultBranch,
  )
  const branchExplicitlyChosen = branchDirty && selectedRef !== null
  const defaultBranchMissing = !refsLoading
    && refsError === null
    && branches.length > 0
    && !defaultBranchMatched
    && !branchExplicitlyChosen
  const branchHint = refsLoading
    ? t('Loading branches…')
    : refsError !== null
      ? t('Unable to load branches.')
      : branches.length === 0
        ? t('This repository has no branches yet.')
        : defaultBranchMissing
          ? t('The current default branch was not found in the branch list. Choose a new default branch.')
          : t('Used as the default base ref for new worktrees.')

  return (
    <Dialog
      open={open}
      title={t('Repository settings')}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            loading={saving}
            disabled={saving}
          >
            {t('Save')}
          </Button>
        </>
      )}
    >
      <form id={formId} className="space-y-4" onSubmit={(event) => void submit(event)}>
        <section className="space-y-3">
          <h3 className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
            {t('General')}
          </h3>
          <Field label={t('Name')} required>
            <Input
              size="small"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              spellCheck={false}
              autoFocus
              disabled={saving}
            />
          </Field>
          <Field label={t('Path')}>
            <div className="flex items-center gap-1.5 rounded-md border border-line bg-canvas px-2.5 py-1.5">
              <span className="min-w-0 flex-1 break-all font-mono text-[11px] leading-snug text-ink">
                {repo.path}
              </span>
              <Button
                size="xs"
                variant="ghost"
                icon={<CopyIcon />}
                disabled={saving}
                aria-label={t('Copy path')}
                onClick={() => void copyPath()}
              >
                {copied ? t('Copied') : t('Copy')}
              </Button>
            </div>
          </Field>
          <Field label={t('Host')}>
            <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11.5px] text-ink">
              {host.name}
            </div>
          </Field>
          <Field label={t('Default branch')} hint={branchHint}>
            <BranchRefPicker
              ariaLabel={t('Default branch')}
              branches={branches}
              value={selectedRef}
              defaultBranch={repo.defaultBranch || ''}
              loading={refsLoading}
              disabled={saving}
              onChange={(branch) => {
                setSelectedRef(branch)
                setBranchDirty(true)
                setError(null)
              }}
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
        </section>
        <section className="space-y-2 border-t border-line pt-3">
          <h3 className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
            {t('Danger')}
          </h3>
          <p className="text-[10.5px] leading-relaxed text-muted">
            {t('Remove this repository from iCode. Files on disk are kept.')}
          </p>
          <Button
            size="sm"
            variant="secondary"
            tone="danger"
            icon={<RemoveIcon />}
            disabled={saving}
            onClick={() => setRemoveOpen(true)}
          >
            {t('Remove repository…')}
          </Button>
        </section>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
