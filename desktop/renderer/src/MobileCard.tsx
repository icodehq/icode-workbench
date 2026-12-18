import { useCallback, useEffect, useState } from 'react'
import {
  createMobilePairing,
  disableMobile,
  enableMobile,
  getMobileStatus,
  renameMobileDevice,
  revokeMobileDevice,
} from '@shared/client/api/mobile'
import type { MobileDevice, MobilePairing, MobileStatus } from '@shared/client/types/mobile'
import { Alert, Button, Dialog, Input } from '@shared/ui'
import { useT } from './i18n'

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : fallback
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function formatSeen(value: string | null): string {
  if (value === null) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const diff = Date.now() - date.getTime()
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return date.toLocaleDateString()
}

export function MobileCard() {
  const t = useT()
  const [status, setStatus] = useState<MobileStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pairing, setPairing] = useState<MobilePairing | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [notice, setNotice] = useState<string | null>(null)
  const [disableConfirm, setDisableConfirm] = useState(false)
  const [revoking, setRevoking] = useState<MobileDevice | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)

  const applyStatus = useCallback((next: MobileStatus) => {
    setStatus(next)
    if (!next.enabled) setPairing(null)
  }, [])

  const loadStatus = useCallback(async (silent = false) => {
    try {
      const next = await getMobileStatus()
      applyStatus(next)
      setError(null)
    } catch (cause) {
      if (!silent) setError(messageOf(cause, t('Could not load mobile access.')))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [applyStatus, t])

  useEffect(() => {
    let alive = true
    const load = async (silent: boolean) => {
      try {
        const next = await getMobileStatus()
        if (!alive) return
        applyStatus(next)
        setError(null)
      } catch (cause) {
        if (alive && !silent) setError(messageOf(cause, t('Could not load mobile access.')))
      } finally {
        if (alive && !silent) setLoading(false)
      }
    }
    void load(false)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true)
    }, 2500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [applyStatus, t])

  useEffect(() => {
    if (pairing === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pairing])

  async function enable(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await enableMobile()
      applyStatus(next)
      setDisableConfirm(false)
      await createPairing()
    } catch (cause) {
      setError(messageOf(cause, t('Could not enable mobile access.')))
    } finally {
      setBusy(false)
    }
  }

  async function createPairing(): Promise<void> {
    try {
      const result = await createMobilePairing()
      setPairing(result.pairing)
      setNow(Date.now())
      setError(null)
    } catch (cause) {
      setPairing(null)
      setError(messageOf(cause, t('Could not create a pairing code.')))
    }
  }

  async function disable(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await disableMobile()
      applyStatus(next)
      setDisableConfirm(false)
      setPairing(null)
    } catch (cause) {
      setError(messageOf(cause, t('Could not disable mobile access.')))
    } finally {
      setBusy(false)
    }
  }

  function beginRename(device: MobileDevice): void {
    setRenameId(device.id)
    setRenameValue(device.name)
    setNotice(null)
  }

  async function saveRename(): Promise<void> {
    const id = renameId
    const name = renameValue.trim()
    if (id === null || name === '' || renameBusy) return
    setRenameBusy(true)
    try {
      const result = await renameMobileDevice(id, name)
      setStatus((current) => current === null
        ? current
        : {
            ...current,
            devices: current.devices.map((device) => (device.id === id ? result.device : device)),
          })
      setRenameId(null)
    } catch (cause) {
      setError(messageOf(cause, t('Could not rename the device.')))
    } finally {
      setRenameBusy(false)
    }
  }

  async function confirmRevoke(): Promise<void> {
    if (revoking === null || revokeBusy) return
    setRevokeBusy(true)
    setRevokeError(null)
    try {
      await revokeMobileDevice(revoking.id)
      const id = revoking.id
      setStatus((current) => current === null
        ? current
        : {
            ...current,
            devices: current.devices.map((device) => (device.id === id
              ? { ...device, revoked: true, revokedAt: new Date().toISOString() }
              : device)),
          })
      setNotice(t('{name} was revoked.', { name: revoking.name }))
      setRevoking(null)
    } catch (cause) {
      setRevokeError(messageOf(cause, t('Could not revoke the device.')))
    } finally {
      setRevokeBusy(false)
    }
  }

  if (loading) {
    return (
      <section className="rounded-[12px] border border-line bg-panel-raised/35 p-4">
        <h2 className="text-[13px] font-semibold tracking-[-0.005em] text-ink">{t('Mobile')}</h2>
        <p className="mt-2 text-[11px] text-muted">{t('Checking mobile access…')}</p>
      </section>
    )
  }

  const enabled = status?.enabled === true
  const pairingExpired = pairing !== null && Date.parse(pairing.expiresAt) <= now
  const remainingMs = pairing === null ? 0 : Date.parse(pairing.expiresAt) - now
  const hasLanEndpoint = status?.endpoints.some((endpoint) => !/127\.0\.0\.1|localhost|\[::1\]/u.test(endpoint.url)) ?? false
  const activeDevices = status?.devices.filter((device) => !device.revoked) ?? []

  return (
    <section className="rounded-[12px] border border-line bg-panel-raised/35 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold tracking-[-0.005em] text-ink">{t('Mobile')}</h2>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
            {t('Pair your phone on this network to monitor sessions, answer approvals, and reply.')}
          </p>
        </div>
        {enabled ? (
          <Button size="sm" variant="ghost" onClick={() => void loadStatus(false)}>
            {t('Refresh')}
          </Button>
        ) : null}
      </div>

      <div className="mt-3 space-y-2.5">
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        {notice !== null ? <Alert type="success" showIcon message={notice} /> : null}
        {status?.error !== undefined && status.error !== '' ? (
          <Alert type="error" showIcon message={t('Mobile listener error')} description={status.error} />
        ) : null}

        {!enabled ? (
          <div className="space-y-2.5">
            <p className="text-[11px] leading-relaxed text-muted">
              {t('Mobile access is off. Nothing is listening on the network until you enable it.')}
            </p>
            <Button size="sm" variant="primary" loading={busy} onClick={() => void enable()}>
              {t('Enable mobile access')}
            </Button>
          </div>
        ) : (
          <>
            <div className="rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status?.listening ? 'bg-success' : 'bg-warning'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink">
                  {status?.listening ? t('Listening for mobile devices') : t('Mobile listener is stopped')}
                </span>
                {status?.listening ? (
                  <span className="shrink-0 font-mono text-[10px] text-muted">
                    :{status.port}
                  </span>
                ) : null}
              </div>
              {status?.endpoints !== undefined && status.endpoints.length > 0 ? (
                <div className="mt-2 space-y-1 border-t border-line/60 pt-2">
                  {status.endpoints.map((endpoint) => (
                    <div key={endpoint.url} className="flex items-center gap-2 text-[10.5px]">
                      <span className="shrink-0 text-muted">{endpoint.name}</span>
                      <span className="min-w-0 flex-1 truncate text-right font-mono text-[10px] text-ink">{endpoint.url}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {status?.fingerprint !== undefined && status.fingerprint !== '' ? (
                <div className="mt-1.5 flex items-center gap-2 border-t border-line/60 pt-1.5 text-[10px]">
                  <span className="shrink-0 text-muted">{t('Host key')}</span>
                  <span className="min-w-0 flex-1 truncate text-right font-mono text-ink" title={status.fingerprint}>
                    {status.fingerprint}
                  </span>
                </div>
              ) : null}
              {status?.listening && !hasLanEndpoint ? (
                <p className="mt-2 border-t border-line/60 pt-2 text-[10.5px] leading-snug text-warning">
                  {t('No LAN address was found. Connect this computer and your phone to the same network.')}
                </p>
              ) : null}
              {!status?.listening ? (
                <div className="mt-2 flex justify-end border-t border-line/60 pt-2">
                  <Button size="xs" variant="ghost" loading={busy} onClick={() => void enable()}>
                    {t('Retry listener')}
                  </Button>
                </div>
              ) : null}
            </div>

            {status?.listening ? (
              <div className="flex flex-col items-center gap-2 rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-3">
                {pairing !== null && !pairingExpired ? (
                  <>
                    <img
                      src={pairing.qrDataUrl}
                      alt={t('Pairing QR code')}
                      className="h-[196px] w-[196px] rounded-[6px] bg-white p-2"
                    />
                    <p className="text-center text-[10.5px] leading-relaxed text-muted">
                      {t('Scan with the iCode mobile app. This code works once and expires in {time}.', {
                        time: formatCountdown(remainingMs),
                      })}
                    </p>
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-2 py-4">
                    <p className="text-[11px] text-muted">
                      {pairingExpired ? t('Pairing code expired.') : t('Show a pairing code to add a phone.')}
                    </p>
                    <Button size="sm" variant="primary" onClick={() => void createPairing()}>
                      {t('Show pairing code')}
                    </Button>
                  </div>
                )}
                {pairing !== null ? (
                  <Button size="xs" variant="ghost" onClick={() => void createPairing()}>
                    {t('New code')}
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div>
              <div className="pb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted">
                {t('Paired devices ({count})', { count: activeDevices.length })}
              </div>
              {status?.devices !== undefined && status.devices.length > 0 ? (
                <div className="space-y-1.5">
                  {status.devices.map((device) => (
                    <div key={device.id} className="rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2">
                      {renameId === device.id ? (
                        <form
                          className="flex items-center gap-1.5"
                          onSubmit={(event) => {
                            event.preventDefault()
                            void saveRename()
                          }}
                        >
                          <Input
                            value={renameValue}
                            onChange={(event) => setRenameValue(event.target.value)}
                            aria-label={t('Device name')}
                            autoFocus
                            maxLength={80}
                          />
                          <Button type="submit" size="sm" variant="primary" loading={renameBusy} disabled={renameValue.trim() === ''}>
                            {t('Save')}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setRenameId(null)}>{t('Cancel')}</Button>
                        </form>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${device.revoked ? 'bg-faint' : 'bg-success'}`} aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] text-ink">{device.name}</div>
                            <div className="mt-0.5 truncate text-[10px] text-muted">
                              {[
                                device.platform || t('mobile'),
                                device.appVersion || '',
                                device.revoked
                                  ? t('Revoked')
                                  : device.lastSeenAt !== null
                                    ? t('Seen {time}', { time: formatSeen(device.lastSeenAt) })
                                    : t('Not connected yet'),
                              ].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          {!device.revoked ? (
                            <>
                              <Button size="xs" variant="ghost" onClick={() => beginRename(device)}>{t('Rename')}</Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                tone="danger"
                                onClick={() => {
                                  setRevokeError(null)
                                  setRevoking(device)
                                }}
                              >
                                {t('Revoke')}
                              </Button>
                            </>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-muted">{t('No devices paired yet.')}</p>
              )}
            </div>

            <div className="border-t border-line/60 pt-2.5">
              {disableConfirm ? (
                <div className="rounded-[7px] border border-warning/40 bg-warning/5 px-2.5 py-2">
                  <p className="text-[10.5px] leading-relaxed text-warning">
                    {t('Disable mobile access? Phones will be disconnected until you enable it again. Paired devices are kept.')}
                  </p>
                  <div className="mt-2 flex justify-end gap-2">
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDisableConfirm(false)}>
                      {t('Cancel')}
                    </Button>
                    <Button size="sm" variant="primary" loading={busy} onClick={() => void disable()}>
                      {t('Disable')}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" variant="ghost" tone="danger" onClick={() => setDisableConfirm(true)}>
                  {t('Disable mobile access')}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      <Dialog
        open={revoking !== null}
        title={revoking === null ? '' : t('Revoke {name}?', { name: revoking.name })}
        description={t('This phone will be disconnected immediately and must pair again to reconnect.')}
        onClose={() => {
          if (!revokeBusy) setRevoking(null)
        }}
        footer={(
          <>
            <Button variant="ghost" disabled={revokeBusy} onClick={() => setRevoking(null)}>
              {t('Cancel')}
            </Button>
            <Button tone="danger" loading={revokeBusy} onClick={() => void confirmRevoke()}>
              {t('Revoke device')}
            </Button>
          </>
        )}
      >
        {revokeError !== null ? <Alert type="error" showIcon message={revokeError} /> : null}
      </Dialog>
    </section>
  )
}
