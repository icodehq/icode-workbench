import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { createRepo, inspectRepo } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { RepoInspection } from '@shared/client/types/onboarding'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Badge, Button, Dialog, Field, Input, Progress } from '@shared/ui'
import { RepoOperationController, type RepoOperationStatus } from '@shared/workbench/repo-operation-controller'
import { FolderPicker } from './FolderPicker'
import { translate as tr, useT } from '@shared/i18n'

export interface OpenFolderDialogProps {
  open: boolean
  host: Host
  initialPath?: string
  onClose: () => void
  onRepositoryChanged: (host: Host, repo: Repo) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function submitLabel(inspection: RepoInspection | null): string {
  if (inspection === null) return tr('Choose folder')
  if (inspection.kind === 'repository') return tr('Add project')
  if (inspection.kind === 'unborn') return tr('Create first commit & add')
  if (inspection.kind === 'gitless') return tr('Initialize Git & add')
  return tr('Choose a repository')
}

export function OpenFolderDialog({
  open,
  host,
  initialPath = '',
  onClose,
  onRepositoryChanged,
}: OpenFolderDialogProps) {
  const t = useT()
  const formId = useId()
  const [path, setPath] = useState(initialPath)
  const [browsing, setBrowsing] = useState(false)
  const [inspection, setInspection] = useState<RepoInspection | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('')
  const [identityName, setIdentityName] = useState('')
  const [identityEmail, setIdentityEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [operation, setOperation] = useState<RepoOperationStatus | null>(null)
  const controllerRef = useRef<RepoOperationController | null>(null)
  const startedRef = useRef(false)

  function disposeController(): void {
    controllerRef.current?.dispose()
    controllerRef.current = null
  }

  function reset(): void {
    disposeController()
    setPath('')
    setBrowsing(false)
    setInspection(null)
    setChecking(false)
    setError(null)
    setName('')
    setDefaultBranch('')
    setIdentityName('')
    setIdentityEmail('')
    setSaving(false)
    setOperation(null)
    startedRef.current = false
  }

  useEffect(() => () => {
    controllerRef.current?.dispose()
    controllerRef.current = null
  }, [])

  const initialCheck = useRef(false)
  useEffect(() => {
    if (initialCheck.current) return
    initialCheck.current = true
    if (initialPath.length > 0) void inspect(initialPath)
    // The dialog is mounted for one folder; later path edits inspect explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function close(): void {
    disposeController()
    onClose()
  }

  async function inspect(target: string): Promise<RepoInspection | null> {
    const trimmed = target.trim()
    if (trimmed.length === 0) {
      setError(t('Choose a folder on the host.'))
      return null
    }
    setChecking(true)
    setError(null)
    setInspection(null)
    setOperation(null)
    try {
      const result = await inspectRepo(host.id, trimmed)
      setPath(result.path)
      setInspection(result)
      setName('')
      setDefaultBranch(result.currentBranch)
      setIdentityName(result.identity.name)
      setIdentityEmail(result.identity.email)
      return result
    } catch (cause) {
      setError(errorText(cause, t('The folder could not be inspected.')))
      return null
    } finally {
      setChecking(false)
    }
  }

  function choosePath(selected: string): void {
    setBrowsing(false)
    setPath(selected)
    void inspect(selected)
  }

  async function addExisting(target: RepoInspection): Promise<void> {
    setSaving(true)
    setError(null)
    try {
      const result = await createRepo(host.id, {
        path: target.root.length > 0 ? target.root : target.path,
        ...(name.trim().length > 0 ? { name: name.trim() } : {}),
        ...(defaultBranch.trim().length > 0 ? { defaultBranch: defaultBranch.trim() } : {}),
      })
      onRepositoryChanged(host, result.repo)
      reset()
      onClose()
    } catch (cause) {
      setError(errorText(cause, t('The repository could not be added.')))
    } finally {
      setSaving(false)
    }
  }

  function startPreparation(target: RepoInspection): void {
    if (!target.canInitialize) {
      setError(target.blockedReason ?? t('This folder cannot be initialized.'))
      return
    }
    const identity = {
      name: identityName.trim(),
      email: identityEmail.trim(),
    }
    if (!target.identity.configured && (identity.name.length === 0 || identity.email.length === 0)) {
      setError(t('Enter an author name and email to create the first commit.'))
      return
    }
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
            reset()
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
      operation: 'init',
      path: target.path,
      ...(name.trim().length > 0 ? { name: name.trim() } : {}),
      ...(defaultBranch.trim().length > 0 ? { defaultBranch: defaultBranch.trim() } : {}),
      ...(!target.identity.configured ? { identity } : {}),
    })
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (saving || checking) return
    let current = inspection
    if (current === null || current.path !== path.trim()) {
      // First click inspects so the user can review the folder state and, when
      // needed, supply an identity before the second click registers or
      // initializes it.
      await inspect(path)
      return
    }
    if (current.kind === 'repository') {
      await addExisting(current)
      return
    }
    if (current.kind === 'parent') {
      setError(current.blockedReason ?? t('Choose one of the repositories in this folder.'))
      return
    }
    startPreparation(current)
  }

  const requiresIdentity = inspection !== null
    && (inspection.kind === 'unborn' || inspection.kind === 'gitless')
    && !inspection.identity.configured
  const busy = checking || saving
  const canSubmit = path.trim().length > 0 && !busy && inspection?.kind !== 'parent'

  return (
    <Dialog
      open={open}
      title={t('Open folder')}
      description={`Register a project folder on ${host.name}.`}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            loading={checking || saving}
            disabled={!canSubmit}
          >
            {submitLabel(inspection)}
          </Button>
        </>
      )}
    >
      {browsing ? (
        <FolderPicker
          hostId={host.id}
          hostName={host.name}
          initialPath={path}
          onSelect={choosePath}
          onCancel={() => setBrowsing(false)}
        />
      ) : (
        <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
          <Field label={t('Folder')} required hint={t('An absolute path on the host.')}>
            <div className="flex items-center gap-1.5">
              <Input
                size="small"
                value={path}
                onChange={(event) => {
                  setPath(event.target.value)
                  setInspection(null)
                  setError(null)
                  setOperation(null)
                }}
                placeholder={`/home/${host.name}/src/project`}
                spellCheck={false}
                disabled={busy}
              />
              <Button size="sm" variant="ghost" onClick={() => setBrowsing(true)} disabled={busy}>
                Browse
              </Button>
            </div>
          </Field>

          {inspection !== null ? (
            <div className="space-y-2 rounded-md border border-line bg-canvas px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-ink">
                  {inspection.kind === 'repository' ? t('Git repository')
                    : inspection.kind === 'unborn' ? t('Git repository with no commits')
                      : inspection.kind === 'gitless' ? t('Not a Git repository')
                        : t('Contains Git repositories')}
                </span>
                {inspection.kind === 'repository'
                  ? <Badge status="success" text="Ready to add" />
                  : inspection.kind === 'parent'
                    ? <Badge status="warning" text="Choose one" />
                    : <Badge status="processing" text="Needs first commit" />}
              </div>
              <p className="break-all text-[10.5px] leading-relaxed text-muted">
                {inspection.root.length > 0 && inspection.root !== inspection.path
                  ? `${inspection.path} · repository root ${inspection.root}`
                  : inspection.path}
              </p>
              {inspection.kind === 'repository' && inspection.currentBranch.length > 0 ? (
                <p className="text-[10.5px] text-muted">Current branch: {inspection.currentBranch}</p>
              ) : null}
              {inspection.blockedReason !== undefined && inspection.blockedReason.length > 0 ? (
                <Alert type="warning" showIcon message={inspection.blockedReason} />
              ) : null}
              {inspection.kind === 'parent' ? (
                <div className="space-y-1">
                  {(inspection.repositories ?? []).map((candidate) => (
                    <button
                      key={candidate.path}
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11.5px] text-ink hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      onClick={() => choosePath(candidate.path)}
                    >
                      <span className="truncate">{candidate.displayName}</span>
                      <span className="shrink-0 text-[10px] text-muted">{t('Choose')}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {inspection !== null && inspection.kind === 'repository' ? (
            <>
              <Field label={t('Name')} hint={t('Optional display name.')}>
                <Input
                  size="small"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={inspection.path.split(/[\\/]/).filter(Boolean).pop() ?? 'Project'}
                  disabled={busy}
                />
              </Field>
              <Field label={t('Default branch')} hint={t('Optional; the current branch is used otherwise.')}>
                <Input
                  size="small"
                  value={defaultBranch}
                  onChange={(event) => setDefaultBranch(event.target.value)}
                  placeholder={inspection.currentBranch || 'main'}
                  spellCheck={false}
                  disabled={busy}
                />
              </Field>
            </>
          ) : null}

          {requiresIdentity ? (
            <>
              <div>
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
                  Author identity
                </p>
                <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">
                  Git has no author identity on this host. It will be written to this repository's
                  local config for the first commit.
                </p>
              </div>
              <Field label={t('Author name')} required>
                <Input
                  size="small"
                  value={identityName}
                  onChange={(event) => setIdentityName(event.target.value)}
                  disabled={busy}
                />
              </Field>
              <Field label={t('Author email')} required>
                <Input
                  size="small"
                  value={identityEmail}
                  onChange={(event) => setIdentityEmail(event.target.value)}
                  disabled={busy}
                />
              </Field>
            </>
          ) : null}

          {operation !== null && operation.phase === 'connecting' ? (
            <div className="space-y-1.5">
              <p className="text-[10.5px] text-muted">{t('Starting the preparation…')}</p>
              <Progress label={t('Repository preparation')} />
            </div>
          ) : null}
          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        </form>
      )}
    </Dialog>
  )
}
