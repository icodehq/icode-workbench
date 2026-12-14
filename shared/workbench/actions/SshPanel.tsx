import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { sshGenerate, sshStatus, sshTest, sshTrust, type SSHScope } from '@shared/client/api/ssh'
import type { SSHStatus, SSHTestResult } from '@shared/client/types/onboarding'
import { Alert, Button, Checkbox } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface SshPanelProps {
  hostId: string
  scope: SSHScope
  url: string
  onTested: (ok: boolean) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function SshPanel({ hostId, scope, url, onTested }: SshPanelProps) {
  const t = useT()
  const [status, setStatus] = useState<SSHStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [consent, setConsent] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<SSHTestResult | null>(null)
  const [trustChecked, setTrustChecked] = useState(false)
  const [trusting, setTrusting] = useState(false)

  const attemptId = scope.attemptId
  const repoId = scope.repoId
  const scopeKey = `${repoId ?? ''}:${attemptId ?? ''}`

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setTest(null)
    onTested(false)
    sshStatus(hostId, scope)
      .then((next) => {
        if (cancelled) return
        setStatus(next)
        setPublicKey(next.keys[0]?.publicKey ?? null)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause, t('Unable to inspect SSH on the host.')))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      onTested(false)
    }
    // scopeKey captures the selected repo/attempt; url resets a stale test.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, scopeKey, url])

  async function generate(): Promise<void> {
    if (!consent || generating) return
    setGenerating(true)
    setError(null)
    try {
      const result = await sshGenerate(hostId, scope, true)
      setPublicKey(result.publicKey)
      setConsent(false)
      const next = await sshStatus(hostId, scope)
      setStatus(next)
    } catch (cause) {
      setError(errorText(cause, t('The SSH key could not be generated.')))
    } finally {
      setGenerating(false)
    }
  }

  async function runTest(): Promise<void> {
    if (testing) return
    setTesting(true)
    setError(null)
    setTest(null)
    try {
      const result = await sshTest(hostId, scope, url.trim())
      setTest(result)
      onTested(result.status === 'ok')
    } catch (cause) {
      setError(errorText(cause, t('The SSH connection could not be tested.')))
      onTested(false)
    } finally {
      setTesting(false)
    }
  }

  async function trust(): Promise<void> {
    if (test === null || trusting || !trustChecked) return
    setTrusting(true)
    setError(null)
    try {
      await sshTrust(hostId, scope, {
        host: test.host ?? '',
        port: test.port ?? 22,
        fingerprints: (test.fingerprints ?? []).map((entry) => entry.fingerprint),
      })
      setTrustChecked(false)
      await runTest()
    } catch (cause) {
      setError(errorText(cause, t('The host key could not be trusted.')))
    } finally {
      setTrusting(false)
    }
  }

  async function copyKey(): Promise<void> {
    if (publicKey === null) return
    try {
      await navigator.clipboard.writeText(publicKey)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setError(t('Could not copy the public key.'))
    }
  }

  if (loading) {
    return (
      <div className="space-y-2 rounded-md border border-line bg-canvas p-3" aria-hidden="true">
        <div className="h-2.5 w-28 animate-pulse rounded bg-panel-raised/70 motion-reduce:animate-none" />
        <div className="h-8 w-full animate-pulse rounded bg-panel-raised/50 motion-reduce:animate-none" />
        <div className="h-2.5 w-40 animate-pulse rounded bg-panel-raised/70 motion-reduce:animate-none" />
      </div>
    )
  }
  if (status === null) {
    return error !== null ? <Alert type="error" showIcon message={error} /> : null
  }
  if (!status.sshAvailable) {
    return <Alert type="error" showIcon message={t('SSH is not available on this host.')} />
  }

  return (
    <div className="space-y-3 rounded-md border border-line bg-canvas p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
          SSH key
        </span>
        <span className="inline-flex items-center gap-1.5 text-[10px] text-muted">
          <span className={`h-1.5 w-1.5 rounded-full ${status.keyExists ? 'bg-success' : 'bg-line-strong'}`} />
          {status.keyExists ? t('Repository key ready') : t('No key yet')}
        </span>
      </div>

      {publicKey !== null ? (
        <div className="space-y-2">
          <div className="rounded-md border border-line bg-panel px-2.5 py-2">
            <pre className="max-h-20 select-all overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-relaxed text-ink">
              {publicKey}
            </pre>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] text-muted">{t('Add it to your Git provider before testing.')}</p>
            <Button size="sm" variant="ghost" onClick={() => void copyKey()}>
              {copied ? t('Copied') : t('Copy public key')}
            </Button>
          </div>
          <p className="text-[10px] leading-relaxed text-muted">
            The private key stays in <code className="rounded bg-panel-raised px-1 py-0.5">.git/icode/ssh</code>{' '}
            and is readable by anyone who can read the repository.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)}>
            Create an ed25519 key inside this repository
          </Checkbox>
          <div className="flex items-center justify-between gap-2">
            <p className="max-w-[24ch] text-[10px] leading-snug text-muted">
              Or use the host's existing SSH config and agent.
            </p>
            <Button
              size="sm"
              variant="ghost"
              disabled={!consent || generating}
              loading={generating}
              onClick={() => void generate()}
            >
              Generate key
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-line pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
            Connection
          </span>
          {test?.status === 'ok' ? (
            <span role="status" className="inline-flex items-center gap-1.5 text-[10px] text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success" />
              Connected
            </span>
          ) : null}
        </div>
        <Button size="sm" variant="ghost" loading={testing} onClick={() => void runTest()}>
          Test connection
        </Button>
        {test !== null && test.status !== 'ok' ? (
          <div className="space-y-2">
            <Alert
              type={test.status === 'host_key_unknown' ? 'warning' : 'error'}
              showIcon
              message={
                test.status === 'host_key_unknown'
                  ? t('The host key is not trusted yet.')
                  : test.status === 'auth_failed'
                    ? t('The host rejected this key.')
                    : test.status === 'ssh_unavailable'
                      ? t('SSH is unavailable.')
                      : t('The host could not be reached.')
              }
              description={test.detail}
            />
            {test.status === 'host_key_unknown' && (test.fingerprints ?? []).length > 0 ? (
              <div className="space-y-2 rounded-md border border-line bg-panel px-2.5 py-2">
                <p className="text-[10px] leading-relaxed text-muted">
                  Verify these fingerprints with the Git provider before trusting:
                </p>
                <div className="space-y-0.5">
                  {test.fingerprints?.map((entry) => (
                    <p key={entry.fingerprint} className="select-all break-all font-mono text-[10px] leading-relaxed text-ink">
                      {entry.type} {entry.fingerprint}
                    </p>
                  ))}
                </div>
                <Checkbox checked={trustChecked} onChange={(event) => setTrustChecked(event.target.checked)}>
                  I verified these fingerprints
                </Checkbox>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!trustChecked || trusting}
                  loading={trusting}
                  onClick={() => void trust()}
                >
                  Trust host
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </div>
    </div>
  )
}
