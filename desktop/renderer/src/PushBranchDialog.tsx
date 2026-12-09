import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { publishBranch, pushBranch } from '@shared/client/api/scm'
import { sshGenerate, sshStatus } from '@shared/client/api/ssh'
import type { GitUpstreamResult } from '@shared/client/types/scm'
import type { SSHStatus } from '@shared/client/types/onboarding'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Checkbox, Dialog } from '@shared/ui'

interface PushBranchDialogProps {
  open: boolean
  hostId: string | null
  worktree: Worktree | null
  upstream: string | undefined
  onClose: () => void
  onPushed: (result: GitUpstreamResult) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function PushBranchDialog({
  open,
  hostId,
  worktree,
  upstream,
  onClose,
  onPushed,
}: PushBranchDialogProps) {
  const [mode, setMode] = useState<'push' | 'auth'>('push')
  const [pushing, setPushing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [authRequired, setAuthRequired] = useState(false)
  const [ssh, setSSH] = useState<SSHStatus | null>(null)
  const [sshLoading, setSSHLoading] = useState(false)
  const [sshError, setSSHError] = useState<string | null>(null)
  const [consent, setConsent] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [copied, setCopied] = useState(false)
  const publicKeyRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!open) return
    setMode('push')
    setPushing(false)
    setError(null)
    setAuthRequired(false)
    setSSH(null)
    setSSHError(null)
    setConsent(false)
    setGenerating(false)
    setCopied(false)
  }, [open, worktree?.id])

  function close(): void {
    if (!pushing && !generating) onClose()
  }

  async function confirm(): Promise<void> {
    if (!hostId || !worktree || pushing) return
    setPushing(true)
    setError(null)
    setAuthRequired(false)
    try {
      const result = upstream
        ? await pushBranch(hostId, worktree.id)
        : await publishBranch(hostId, worktree.id)
      onPushed(result)
      onClose()
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'git_auth_required') setAuthRequired(true)
      setError(errorText(cause, upstream ? 'The push failed.' : 'The branch could not be published.'))
    } finally {
      setPushing(false)
    }
  }

  async function loadSSH(): Promise<void> {
    if (!hostId || !worktree) return
    setSSHLoading(true)
    setSSHError(null)
    setCopied(false)
    try {
      const result = await sshStatus(hostId, { repoId: worktree.repoId })
      setSSH(result)
    } catch (cause) {
      setSSHError(errorText(cause, 'SSH status could not be loaded.'))
    } finally {
      setSSHLoading(false)
    }
  }

  function openAuth(): void {
    setMode('auth')
    void loadSSH()
  }

  async function generate(): Promise<void> {
    if (!hostId || !worktree || !consent || generating) return
    setGenerating(true)
    setSSHError(null)
    setCopied(false)
    try {
      await sshGenerate(hostId, { repoId: worktree.repoId }, true)
      await loadSSH()
      setConsent(false)
    } catch (cause) {
      setSSHError(errorText(cause, 'The SSH key could not be created.'))
    } finally {
      setGenerating(false)
    }
  }

  async function copyPublicKey(): Promise<void> {
    const key = ssh?.keys[0]?.publicKey ?? ''
    if (key.length === 0) return
    try {
      await navigator.clipboard.writeText(key)
      setCopied(true)
    } catch {
      const textarea = publicKeyRef.current
      textarea?.focus()
      textarea?.select()
      setSSHError('Clipboard access failed; select the key text and copy it manually.')
    }
  }

  const pushingLabel = upstream ? 'Push' : 'Publish'
  const publicKey = ssh?.keys[0]?.publicKey ?? ''
  const keygenUnavailable = ssh !== null && (!ssh.sshAvailable || !ssh.keygenAvailable)

  return (
    <Dialog
      open={open}
      title={mode === 'auth' ? 'Git authentication' : upstream ? 'Push branch?' : 'Publish branch?'}
      description={worktree?.branch ?? ''}
      onClose={close}
      footer={
        mode === 'auth' ? (
          <>
            <Button type="text" onClick={() => setMode('push')} disabled={generating}>Back</Button>
            <Button type="text" onClick={close} disabled={generating}>Close</Button>
          </>
        ) : (
          <>
            <Button type="text" onClick={close} disabled={pushing}>Cancel</Button>
            <Button type="primary" loading={pushing} onClick={() => void confirm()} disabled={!worktree}>
              {pushingLabel}
            </Button>
          </>
        )
      }
    >
      {mode === 'auth' ? (
        <div className="space-y-3">
          <p className="text-[11.5px] leading-5 text-muted">
            iCode can create a repo-scoped SSH key under <span className="font-mono text-ink">.git/icode/ssh</span>.
            Add the public key to your Git host, then use an SSH remote such as
            <span className="font-mono text-ink"> git@github.com:owner/repo.git</span>.
            HTTPS remotes still need a credential helper or token.
          </p>
          {sshLoading ? <p className="text-[11.5px] text-muted">Checking SSH…</p> : null}
          {sshError ? <Alert type="error" showIcon message={sshError} /> : null}
          {keygenUnavailable ? (
            <Alert
              type="warning"
              showIcon
              message="SSH or ssh-keygen is unavailable on the host."
              description="Install OpenSSH on the host to generate a repo-scoped key."
            />
          ) : null}
          {ssh ? (
            <div className="space-y-2 rounded-md border border-line bg-panel-raised p-2">
              <div className="flex justify-between gap-3 text-[10.5px]">
                <span className="text-faint">Key</span>
                <span className="min-w-0 truncate text-right font-mono text-muted" title={ssh.keyPath}>{ssh.keyPath}</span>
              </div>
              <div className="flex justify-between gap-3 text-[10.5px]">
                <span className="text-faint">Fingerprint</span>
                <span className="min-w-0 truncate text-right font-mono text-muted">{ssh.keys[0]?.fingerprint ?? '—'}</span>
              </div>
              {ssh.keyExists && publicKey.length > 0 ? (
                <>
                  <textarea
                    ref={publicKeyRef}
                    readOnly
                    value={publicKey}
                    rows={3}
                    spellCheck={false}
                    className="w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[10px] text-ink outline-none"
                    aria-label="SSH public key"
                  />
                  <div className="flex items-center gap-2">
                    <Button size="small" onClick={() => void copyPublicKey()}>Copy public key</Button>
                    {copied ? <span className="text-[10.5px] text-success">Copied.</span> : null}
                  </div>
                </>
              ) : (
                <>
                  <Checkbox
                    checked={consent}
                    onChange={(event) => setConsent(event.target.checked)}
                    disabled={generating || keygenUnavailable}
                  >
                    Create a repo-scoped ed25519 key
                  </Checkbox>
                  <Button
                    size="small"
                    type="primary"
                    loading={generating}
                    disabled={!consent || keygenUnavailable}
                    onClick={() => void generate()}
                  >
                    Generate key
                  </Button>
                </>
              )}
              <p className="text-[10px] leading-4 text-faint">
                The key is scoped to this repository and never leaves the host.
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2 text-[11.5px] leading-5 text-muted">
          {upstream ? (
            <p>
              Push <span className="font-mono text-ink">{worktree?.branch}</span> to{' '}
              <span className="font-mono text-ink">{upstream}</span>.
            </p>
          ) : (
            <p>
              Publish <span className="font-mono text-ink">{worktree?.branch}</span> to{' '}
              <span className="font-mono text-ink">origin</span> and set its upstream.
            </p>
          )}
          <p>This sends commits to the remote. Authentication is handled by the host's Git setup.</p>
          {authRequired ? (
            <Alert
              type="warning"
              showIcon
              message="Git authentication failed."
              description="Set up an SSH key or configure a credential helper for the host, then retry."
              action={<Button size="small" onClick={openAuth}>SSH key setup</Button>}
            />
          ) : null}
          {error ? <Alert type="error" showIcon message={error} /> : null}
          <button
            type="button"
            onClick={openAuth}
            className="rounded px-0 py-0.5 text-[11px] text-accent hover:underline"
          >
            Set up an SSH key for this repository…
          </button>
        </div>
      )}
    </Dialog>
  )
}
