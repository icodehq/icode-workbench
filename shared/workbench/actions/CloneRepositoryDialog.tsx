import { useEffect, useId, useRef, useState } from 'react'
import { persistCloneCredential } from '@shared/client/api/repos'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import { Alert, Button, Dialog, Field, Input, Progress } from '@shared/ui'
import { RepoOperationController, type RepoOperationStatus } from '@shared/workbench/repo-operation-controller'
import {
  isCloneableRemoteInput,
  isSshCloneInput,
  isValidCloneName,
  joinCloneDestination,
  suggestedCloneName,
} from '@shared/workbench/actions/clone-input'
import { FolderPicker } from './FolderPicker'
import { SshPanel } from './SshPanel'
import { useT } from '@shared/i18n'

const PARENT_STORE = 'icode.web.cloneParent'

function newAttemptId(): string {
  const cryptoValue = globalThis.crypto as Crypto | undefined
  if (cryptoValue !== undefined && typeof cryptoValue.randomUUID === 'function') {
    return cryptoValue.randomUUID()
  }
  return `attempt-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export interface CloneRepositoryDialogProps {
  open: boolean
  host: Host
  onClose: () => void
  onRepositoryChanged: (host: Host, repo: Repo) => void
  onAdopt: (host: Host, path: string) => void
}

function readRememberedParent(hostId: string): string {
  if (typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(PARENT_STORE)
    if (raw === null) return ''
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const value = parsed[hostId]
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

function rememberParent(hostId: string, parent: string): void {
  if (typeof window === 'undefined' || parent.length === 0) return
  try {
    const raw = window.localStorage.getItem(PARENT_STORE)
    const parsed = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>)
    parsed[hostId] = parent
    window.localStorage.setItem(PARENT_STORE, JSON.stringify(parsed))
  } catch {
    // Remembering is a convenience; a blocked store must not fail the dialog.
  }
}

function progressLabel(status: RepoOperationStatus): string {
  const phase = status.progress?.phase ?? ''
  const labels: Record<string, string> = {
    starting: 'Starting',
    enumerating: 'Enumerating objects',
    counting: 'Counting objects',
    compressing: 'Compressing objects',
    receiving: 'Receiving objects',
    resolving: 'Resolving deltas',
    'checking-out': 'Checking out files',
    done: 'Done',
  }
  return labels[phase] ?? 'Cloning'
}

export function CloneRepositoryDialog({
  open,
  host,
  onClose,
  onRepositoryChanged,
  onAdopt,
}: CloneRepositoryDialogProps) {
  const t = useT()
  const formId = useId()
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [parent, setParent] = useState(() => readRememberedParent(host.id))
  const [browsingParent, setBrowsingParent] = useState(false)
  const [cloning, setCloning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [status, setStatus] = useState<RepoOperationStatus | null>(null)
  const [authUsername, setAuthUsername] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authNeeded, setAuthNeeded] = useState(false)
  const [sshOk, setSshOk] = useState(false)
  const [persistence, setPersistence] = useState<{
    operationId: string
    repoId: string
    repoName: string
  } | null>(null)
  const [persisting, setPersisting] = useState(false)
  const [persistError, setPersistError] = useState<string | null>(null)
  const controllerRef = useRef<RepoOperationController | null>(null)
  const attemptIdRef = useRef(newAttemptId())

  useEffect(() => () => {
    controllerRef.current?.dispose()
    controllerRef.current = null
  }, [])

  function finish(): void {
    controllerRef.current?.dispose()
    controllerRef.current = null
    onClose()
  }

  async function skipCredential(): Promise<void> {
    const pending = persistence
    setPersistence(null)
    if (pending !== null) {
      try {
        await persistCloneCredential(host.id, {
          operationId: pending.operationId, repoId: pending.repoId, mode: 'skip',
        })
      } catch {
        // Skipping is best-effort; the pending credential expires anyway.
      }
    }
    finish()
  }

  function close(): void {
    if (persisting) return
    if (persistence !== null) {
      void skipCredential()
      return
    }
    if (cloning) {
      controllerRef.current?.cancel()
      return
    }
    finish()
  }

  async function saveCredential(): Promise<void> {
    if (persistence === null || persisting) return
    setPersisting(true)
    setPersistError(null)
    try {
      await persistCloneCredential(host.id, {
        operationId: persistence.operationId, repoId: persistence.repoId, mode: 'store',
      })
      setPersistence(null)
      finish()
    } catch (cause) {
      setPersistError(cause instanceof Error ? cause.message : t('The token could not be saved.'))
    } finally {
      setPersisting(false)
    }
  }

  const destination = parent.trim().length > 0 && name.trim().length > 0
    ? joinCloneDestination(parent.trim(), name.trim())
    : ''
  const sshInput = isSshCloneInput(url)
  const authReady = !authNeeded || (authUsername.trim().length > 0 && authPassword.length > 0)
  const canSubmit = isCloneableRemoteInput(url)
    && isValidCloneName(name)
    && parent.trim().length > 0
    && (!sshInput || sshOk)
    && authReady
    && !cloning
    && persistence === null

  function changeUrl(value: string): void {
    setUrl(value)
    setError(null)
    setNotice(null)
    setSshOk(false)
    setAuthNeeded(false)
    if (!nameEdited) setName(suggestedCloneName(value))
  }

  function start(event: React.FormEvent): void {
    event.preventDefault()
    if (!canSubmit) return
    setCloning(true)
    setError(null)
    setNotice(null)
    const controller = new RepoOperationController({
      hostId: host.id,
      onStatus: (next) => {
        setStatus(next)
        if (next.phase === 'connecting' || next.phase === 'running') {
          setCloning(true)
          return
        }
        setCloning(false)
        if (next.phase === 'done') {
          rememberParent(host.id, parent.trim())
          if (next.repository !== null) {
            onRepositoryChanged(host, next.repository)
            if (next.credential?.persistence === 'save-available' && next.operationId !== null) {
              setPersistence({
                operationId: next.operationId,
                repoId: next.repository.id,
                repoName: next.repository.name,
              })
              return
            }
            controllerRef.current?.dispose()
            controllerRef.current = null
            onClose()
            return
          }
          if (next.unborn) {
            const path = next.destination ?? destination
            controllerRef.current?.dispose()
            controllerRef.current = null
            onAdopt(host, path)
            onClose()
            return
          }
          setError(t('The clone finished without a repository.'))
          return
        }
        if (next.phase === 'closed') {
          const kept = next.cleanup === 'failed' && next.destination !== null
          setNotice(
            kept
              ? `Clone cancelled. The partial checkout was kept at ${next.destination}.`
              : t('Clone cancelled.'),
          )
          return
        }
        if (next.phase === 'failed' || next.phase === 'error') {
          const kept = next.cleanup === 'failed' && next.destination !== null
          if (next.code === 'git_auth_required') {
            setAuthNeeded(true)
          }
          setError(
            `${next.message ?? t('The clone failed.')}${
              kept ? ` The partial checkout was kept at ${next.destination}.` : ''
            }`,
          )
          return
        }
      },
    })
    controllerRef.current = controller
    controller.start({
      operation: 'clone',
      url: url.trim(),
      parent: parent.trim(),
      name: name.trim(),
      ...(sshInput
        ? { auth: { kind: 'ssh' as const, attemptId: attemptIdRef.current } }
        : authNeeded && authUsername.trim().length > 0 && authPassword.length > 0
          ? { auth: { kind: 'https' as const, username: authUsername.trim(), password: authPassword } }
          : {}),
    })
  }

  const percent = status?.progress?.percent ?? null

  return (
    <Dialog
      open={open}
      title={t('Clone repository')}
      description={`Clone into a folder on ${host.name}.`}
      onClose={close}
      footer={persistence !== null ? (
        <Button variant="ghost" onClick={close}>
          Close without saving
        </Button>
      ) : (
        <>
          <Button variant="ghost" onClick={close}>
            {cloning ? t('Cancel clone') : t('Close')}
          </Button>
          <Button
            type="submit"
            form={formId}
            loading={cloning}
            disabled={!canSubmit}
          >
            Clone
          </Button>
        </>
      )}
    >
      {persistence !== null ? (
        <div className="space-y-3">
          <Alert
            type="success"
            showIcon
            message={t('Clone finished.')}
            description={`Save this token to ${persistence.repoName}?`}
          />
          <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[10.5px] leading-relaxed text-warning">
            The token is stored in plaintext under <code>.git/icode</code> and is readable by
            anyone who can read the repository or run Git in it.
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" disabled={persisting} onClick={() => void skipCredential()}>
              Skip
            </Button>
            <Button loading={persisting} onClick={() => void saveCredential()}>
              Save to repository
            </Button>
          </div>
          {persistError !== null ? <Alert type="error" showIcon message={persistError} /> : null}
        </div>
      ) : browsingParent ? (
        <FolderPicker
          hostId={host.id}
          hostName={host.name}
          initialPath={parent}
          onSelect={(selected) => {
            setParent(selected)
            setBrowsingParent(false)
            rememberParent(host.id, selected)
          }}
          onCancel={() => setBrowsingParent(false)}
        />
      ) : (
        <form id={formId} className="space-y-3" onSubmit={start}>
          <Field label={t('Repository URL')} required>
            <Input
              size="small"
              value={url}
              onChange={(event) => changeUrl(event.target.value)}
              placeholder="https://github.com/owner/repo.git"
              spellCheck={false}
              disabled={cloning}
            />
          </Field>
          <Field label={t('Folder name')} required>
            <Input
              size="small"
              value={name}
              onChange={(event) => {
                setNameEdited(true)
                setName(event.target.value)
              }}
              disabled={cloning}
            />
          </Field>
          <Field label={t('Clone into')} required hint={t('An existing folder on the host.')}>
            <div className="flex items-center gap-1.5">
              <Input
                size="small"
                value={parent}
                onChange={(event) => setParent(event.target.value)}
                placeholder="/home/you/src"
                spellCheck={false}
                disabled={cloning}
              />
              <Button size="sm" variant="ghost" onClick={() => setBrowsingParent(true)} disabled={cloning}>
                Browse
              </Button>
            </div>
          </Field>
          {destination.length > 0 ? (
            <div className="rounded-md border border-line bg-canvas px-2.5 py-1.5">
              <p className="text-[9.5px] font-medium uppercase tracking-[0.08em] text-muted">
                Destination
              </p>
              <p className="mt-0.5 select-all break-all font-mono text-[10.5px] leading-relaxed text-ink">
                {destination}
              </p>
            </div>
          ) : null}
          {sshInput && !cloning ? (
            <SshPanel
              hostId={host.id}
              scope={{ attemptId: attemptIdRef.current }}
              url={url}
              onTested={setSshOk}
            />
          ) : null}
          {authNeeded && !sshInput ? (
            <div className="space-y-2 rounded-md border border-line bg-canvas px-3 py-2.5">
              <div>
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
                  Authentication
                </p>
                <p className="mt-0.5 text-[11px] text-ink">{t('This repository needs a login.')}</p>
              </div>
              <Field label={t('Username')}>
                <Input
                  size="small"
                  value={authUsername}
                  onChange={(event) => setAuthUsername(event.target.value)}
                  disabled={cloning}
                />
              </Field>
              <Field label={t('Token')}>
                <Input.Password
                  size="small"
                  value={authPassword}
                  onChange={(event) => setAuthPassword(event.target.value)}
                  disabled={cloning}
                />
              </Field>
              <p className="text-[10px] leading-relaxed text-muted">
                Used for this clone only. After a successful clone you can save it to the
                repository or skip it.
              </p>
            </div>
          ) : null}
          {cloning ? (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[10.5px] font-medium text-ink">
                  {progressLabel(status ?? emptyStatus())}
                </span>
                {percent !== null ? (
                  <span className="text-[10.5px] tabular-nums text-muted">{Math.round(percent)}%</span>
                ) : null}
              </div>
              <Progress label={t('Clone progress')} value={percent} />
              {status?.progress !== null && status?.progress !== undefined
                && status.progress.detail.length > 0 ? (
                  <p className="truncate text-[10px] text-muted" title={status.progress.detail}>
                    {status.progress.detail}
                  </p>
                ) : null}
            </div>
          ) : null}
          {notice !== null ? <Alert type="info" showIcon message={notice} /> : null}
          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        </form>
      )}
    </Dialog>
  )
}

function emptyStatus(): RepoOperationStatus {
  return {
    phase: 'connecting',
    repository: null,
    progress: null,
    message: null,
    code: null,
    destination: null,
    unborn: false,
    cleanup: null,
    operationId: null,
    credential: null,
    background: false,
  }
}
