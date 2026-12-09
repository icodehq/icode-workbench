import { useEffect, useId, useState, type FormEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import { createRepo, inspectRepo } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { RepoInspection } from '@shared/client/types/onboarding'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog, Field, Input, Select } from '@shared/ui'

interface AddProjectDialogProps {
  open: boolean
  host: Host | null
  onClose: () => void
  onAdded: (repo: Repo) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function AddProjectDialog({ open, host, onClose, onAdded }: AddProjectDialogProps) {
  const formId = useId()
  const [path, setPath] = useState('')
  const [inspection, setInspection] = useState<RepoInspection | null>(null)
  const [name, setName] = useState('')
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPath('')
    setInspection(null)
    setName('')
    setChecking(false)
    setSaving(false)
    setError(null)
  }, [open])

  const busy = checking || saving
  const inspected = inspection !== null && inspection.path === path.trim()
  const unsupported = inspected
    && (inspection.kind === 'unborn' || inspection.kind === 'gitless')
  const canSubmit = path.trim().length > 0 && !busy && !unsupported
  const submitLabel = inspected && inspection.kind === 'repository' ? 'Add project' : 'Check folder'

  function updatePath(next: string): void {
    setPath(next)
    setInspection(null)
    setError(null)
  }

  async function inspectPath(target: string): Promise<void> {
    const trimmed = target.trim()
    if (!host) return
    if (trimmed.length === 0) {
      setError('Choose a project folder.')
      return
    }
    setChecking(true)
    setError(null)
    setInspection(null)
    try {
      const result = await inspectRepo(host.id, trimmed)
      setPath(result.path)
      setInspection(result)
      setError(null)
    } catch (cause) {
      setError(errorText(cause, 'The folder could not be inspected.'))
    } finally {
      setChecking(false)
    }
  }

  async function browse(): Promise<void> {
    const picker = typeof window === 'undefined' ? undefined : window.icodeShell?.dialog
    if (!picker) {
      setError('The native folder picker is available in the desktop shell. Type the path instead.')
      return
    }
    setError(null)
    try {
      const selected = await picker.pickDirectory({
        ...(path.trim().length > 0 ? { defaultPath: path.trim() } : {}),
      })
      if (selected) {
        setPath(selected)
        await inspectPath(selected)
      }
    } catch (cause) {
      setError(errorText(cause, 'The folder picker could not be opened.'))
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!host || busy) return
    if (!inspected) {
      await inspectPath(path)
      return
    }
    if (inspection.kind === 'parent') {
      setError('Choose one of the repositories inside this folder.')
      return
    }
    if (inspection.kind !== 'repository') {
      setError('Only an existing Git repository can be added here.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await createRepo(host.id, {
        path: inspection.root.length > 0 ? inspection.root : inspection.path,
        ...(name.trim().length > 0 ? { name: name.trim() } : {}),
      })
      onAdded(result.repo)
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The project could not be added.'))
    } finally {
      setSaving(false)
    }
  }

  const candidates = inspection?.kind === 'parent' ? inspection.repositories ?? [] : []

  return (
    <Dialog
      open={open}
      title="Add a project"
      description={host ? `Register a folder on ${host.name}.` : 'Select a host first.'}
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <>
          <Button type="text" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button htmlType="submit" form={formId} loading={checking || saving} disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label="Folder" required hint="An absolute path on the host. The folder must already be a Git checkout.">
          <div className="flex items-center gap-1.5">
            <Input
              size="small"
              value={path}
              onChange={(event) => updatePath(event.target.value)}
              placeholder="/home/you/code/project"
              spellCheck={false}
              disabled={busy}
            />
            <Button size="small" onClick={() => void browse()} disabled={busy}>Browse…</Button>
          </div>
        </Field>

        {inspection?.kind === 'parent' ? (
          <Field label="Repository" hint="This folder contains several repositories.">
            <Select
              size="small"
              value=""
              onChange={(event) => {
                const candidate = candidates.find((entry) => entry.path === event.target.value)
                if (candidate) {
                  setPath(candidate.path)
                  void inspectPath(candidate.path)
                }
              }}
              disabled={busy}
            >
              <option value="">Choose a repository</option>
              {candidates.map((candidate) => (
                <option key={candidate.path} value={candidate.path}>{candidate.displayName}</option>
              ))}
            </Select>
          </Field>
        ) : null}

        {inspected && inspection.kind === 'repository' ? (
          <>
            <dl className="grid grid-cols-[70px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-md border border-line bg-panel-raised px-3 py-2 text-[11.5px]">
              <dt className="text-faint">Folder</dt>
              <dd className="break-all font-mono text-[10.5px] text-muted">{inspection.root || inspection.path}</dd>
              <dt className="text-faint">Branch</dt>
              <dd>{inspection.detached ? 'Detached HEAD' : inspection.currentBranch || '—'}</dd>
            </dl>
            {inspection.detached ? (
              <Alert
                type="warning"
                showIcon
                message="This checkout has a detached HEAD."
                description="The project can be added, but start from a branch before creating worktrees."
              />
            ) : null}
            <Field label="Name" hint="Optional. Defaults to the folder name.">
              <Input
                size="small"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="iCode"
                maxLength={80}
                disabled={busy}
              />
            </Field>
          </>
        ) : null}

        {inspected && inspection.kind === 'parent' ? (
          <Alert
            type="info"
            showIcon
            message="This folder is not a Git checkout."
            description="It contains repositories directly inside it. Choose one above."
          />
        ) : null}

        {inspected && (inspection.kind === 'unborn' || inspection.kind === 'gitless') ? (
          <Alert
            type="warning"
            showIcon
            message="This folder is not an existing Git repository."
            description="Desktop initialization is not wired yet. Choose a folder that already contains a Git checkout."
          />
        ) : null}

        {error ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
