import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Dialog } from '@shared/ui'
import { useT, type Translator } from './i18n'
import type { WslHostStatus, WslSnapshot } from './shell'
import { useWsl } from './use-wsl'

interface WslHostsCardProps {
  openAddSignal?: number
  onHostsChanged?: () => void
  onHostRemoved?: (hostId: string) => void
}

function messageOf(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  return fallback
}

function hostStatus(host: WslHostStatus, t: Translator): { label: string; dot: string } {
  if (host.online) return { label: t('Online'), dot: 'bg-success' }
  switch (host.bridge) {
    case 'error': return { label: t('Error'), dot: 'bg-danger' }
    case 'retrying': return { label: t('Retrying…'), dot: 'bg-warning' }
    case 'starting': return { label: t('Starting…'), dot: 'bg-warning' }
    case 'running': return { label: t('Connecting…'), dot: 'bg-warning' }
    default: return { label: t('Offline'), dot: 'bg-faint' }
  }
}

function availableDistros(snapshot: WslSnapshot): WslSnapshot['distros'] {
  return snapshot.distros
}

export function WslHostsCard({
  openAddSignal,
  onHostsChanged,
  onHostRemoved,
}: WslHostsCardProps) {
  const t = useT()
  const wsl = useWsl()
  const snapshot = wsl.snapshot
  const [addOpen, setAddOpen] = useState(false)
  const [addingDistro, setAddingDistro] = useState<string | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<WslHostStatus | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState<string | null>(null)
  const signalRef = useRef(openAddSignal ?? 0)
  const refreshWsl = wsl.refresh

  useEffect(() => {
    if (openAddSignal === undefined || openAddSignal <= signalRef.current) return
    signalRef.current = openAddSignal
    setAddError(null)
    setAddOpen(true)
    void refreshWsl().catch((cause: unknown) => {
      setAddError(messageOf(cause, t('WSL could not be read.')))
    })
  }, [openAddSignal, refreshWsl, t])

  if (!wsl.apiAvailable) return null
  if (snapshot === null) return null
  if (!snapshot.supported) return null

  const configured = new Set(snapshot.hosts.map((host) => host.distro.toLowerCase()))
  const distros = availableDistros(snapshot)
  const available = distros.filter((distro) => !configured.has(distro.name.toLowerCase()))
  const errorText = wsl.loadError ?? snapshot.error

  async function refresh(): Promise<void> {
    setActionError(null)
    try {
      await wsl.refresh()
    } catch (cause) {
      setActionError(messageOf(cause, t('WSL could not be read.')))
    }
  }

  function openAdd(): void {
    setAddError(null)
    setAddOpen(true)
    void refresh()
  }

  async function addDistro(distro: string): Promise<void> {
    if (addingDistro !== null) return
    setAddingDistro(distro)
    setAddError(null)
    try {
      await wsl.add(distro)
      onHostsChanged?.()
    } catch (cause) {
      setAddError(messageOf(cause, t('Could not add the WSL host.')))
    } finally {
      setAddingDistro(null)
    }
  }

  async function retryHost(distro: string): Promise<void> {
    if (retrying !== null) return
    setRetrying(distro)
    setActionError(null)
    try {
      await wsl.retry(distro)
    } catch (cause) {
      setActionError(messageOf(cause, t('Could not restart the WSL host.')))
    } finally {
      setRetrying(null)
    }
  }

  async function confirmRemove(): Promise<void> {
    if (removing === null || removeBusy) return
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const hostId = removing.hostId
      await wsl.remove(removing.distro)
      setRemoving(null)
      onHostsChanged?.()
      if (hostId !== null) onHostRemoved?.(hostId)
    } catch (cause) {
      setRemoveError(messageOf(cause, t('Could not remove the WSL host.')))
    } finally {
      setRemoveBusy(false)
    }
  }

  return (
    <section className="rounded-[12px] border border-line bg-panel-raised/35 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold tracking-[-0.005em] text-ink">{t('WSL hosts')}</h2>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
            {t('Run agents and terminals inside a WSL distribution on this computer.')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" loading={wsl.loading} onClick={() => void refresh()}>
            {t('Refresh')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!snapshot.guestAvailable}
            onClick={openAdd}
          >
            {t('Add WSL host')}
          </Button>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {errorText !== null ? (
          <Alert
            type="error"
            showIcon
            message={t('WSL could not be read.')}
            description={errorText}
          />
        ) : null}
        {!snapshot.guestAvailable ? (
          <Alert
            type="warning"
            showIcon
            message={t('WSL support files are missing from this installation.')}
            description={t('Reinstall iCode to add WSL hosts.')}
          />
        ) : null}
        {actionError !== null ? (
          <Alert type="error" showIcon message={actionError} />
        ) : null}

        {snapshot.hosts.length === 0 ? (
          <div className="rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {distros.length === 0
              ? t('No WSL distributions found. Install one with `wsl --install`, then refresh.')
              : t('No WSL hosts added yet. Add a distribution to use it as a host.')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {snapshot.hosts.map((host) => {
              const status = hostStatus(host, t)
              const busy = retrying === host.distro
              return (
                <div key={host.distro} className="rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink" title={host.name}>{host.name}</span>
                    <span className="shrink-0 text-[10px] text-muted">{status.label}</span>
                    {!host.online ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        loading={busy}
                        disabled={retrying !== null && !busy}
                        onClick={() => void retryHost(host.distro)}
                      >
                        {t('Retry')}
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      tone="danger"
                      disabled={removeBusy}
                      onClick={() => {
                        setRemoveError(null)
                        setRemoving(host)
                      }}
                    >
                      {t('Remove')}
                    </Button>
                  </div>
                  {host.name !== `${host.distro} (WSL)` ? (
                    <p className="mt-0.5 pl-3.5 font-mono text-[10px] text-faint">{host.distro}</p>
                  ) : null}
                  {host.error !== null ? (
                    <p className="mt-1 pl-3.5 text-[10.5px] leading-snug text-danger">{host.error}</p>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <Dialog
        open={addOpen}
        title={t('Add WSL host')}
        description={t('Choose a WSL distribution to run iCode agents and terminals in.')}
        onClose={() => {
          if (addingDistro === null) setAddOpen(false)
        }}
        footer={(
          <Button variant="ghost" disabled={addingDistro !== null} onClick={() => setAddOpen(false)}>
            {t('Done')}
          </Button>
        )}
      >
        <div className="space-y-2.5">
          {addError !== null ? <Alert type="error" showIcon message={addError} /> : null}
          {snapshot.error !== null ? (
            <Alert type="error" showIcon message={t('WSL could not be read.')} description={snapshot.error} />
          ) : null}
          {!snapshot.guestAvailable ? (
            <Alert
              type="warning"
              showIcon
              message={t('WSL support files are missing from this installation.')}
              description={t('Reinstall iCode to add WSL hosts.')}
            />
          ) : null}
          {distros.length === 0 ? (
            <div className="space-y-2">
              <p className="text-[11.5px] leading-relaxed text-muted">
                {t('No WSL distributions found. Install one with `wsl --install`, then refresh.')}
              </p>
              <Button size="sm" variant="ghost" loading={wsl.loading} onClick={() => void refresh()}>
                {t('Refresh')}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10.5px] text-muted">
                  {available.length === 0
                    ? t('All detected WSL distributions have been added.')
                    : t('{count} distribution(s) available.', { count: available.length })}
                </p>
                <Button size="xs" variant="ghost" loading={wsl.loading} onClick={() => void refresh()}>
                  {t('Refresh')}
                </Button>
              </div>
              <div className="space-y-1.5">
                {distros.map((distro) => {
                  const added = configured.has(distro.name.toLowerCase())
                  const adding = addingDistro === distro.name
                  return (
                    <div
                      key={distro.name}
                      className="flex items-center gap-2 rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="min-w-0 truncate text-[12px] text-ink">{distro.name}</span>
                          {distro.default ? (
                            <span className="shrink-0 rounded-full bg-panel-raised px-1.5 py-0.5 text-[9.5px] text-muted">
                              {t('Default')}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[10px] text-muted">
                          {[distro.state, distro.version > 0 ? `WSL ${distro.version}` : ''].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      {added ? (
                        <span className="shrink-0 text-[10px] text-muted">{t('Added')}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="primary"
                          loading={adding}
                          disabled={addingDistro !== null || !snapshot.guestAvailable}
                          onClick={() => void addDistro(distro.name)}
                        >
                          {t('Add')}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </Dialog>

      <Dialog
        open={removing !== null}
        title={removing === null ? '' : t('Remove {host}?', { host: removing.name })}
        description={t('The WSL host will stop and be removed from iCode. Files and worktrees inside WSL are kept.')}
        onClose={() => {
          if (!removeBusy) setRemoving(null)
        }}
        footer={(
          <>
            <Button variant="ghost" disabled={removeBusy} onClick={() => setRemoving(null)}>
              {t('Cancel')}
            </Button>
            <Button tone="danger" loading={removeBusy} onClick={() => void confirmRemove()}>
              {t('Remove')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2 text-[11.5px] leading-relaxed text-muted">
          <p>
            {t('Any open terminals for this host will close. You can add the distribution again later.')}
          </p>
          {removeError !== null ? <Alert type="error" showIcon message={removeError} /> : null}
        </div>
      </Dialog>
    </section>
  )
}
