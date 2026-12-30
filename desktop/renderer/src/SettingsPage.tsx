import { useEffect, useState, type ReactNode } from 'react'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listHosts } from '@shared/client/api/hosts'
import { listProviders } from '@shared/client/api/providers'
import { cleanupStorage, getStorageInfo, moveStorage } from '@shared/client/api/storage'
import { readMotionPreference, setMotionPreference, type MotionPreference } from '@shared/motion/motion-preference'
import type { Harness } from '@shared/client/types/harness'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { StorageInfo } from '@shared/client/types/storage'
import { Button, Checkbox, Select } from './components/ui'
import { GearIcon } from './components/GearIcon'
import { WslHostsCard } from './WslHostsCard'
import { MobileCard } from './MobileCard'
import { setLocale, useLocale, useT, type Locale, type Translator } from './i18n'
import type { RuntimeStatus, UpdateState } from './shell'
import { useUpdates } from './use-updates'
import {
  readThemePreference,
  setThemePreference,
  type ThemePreference,
} from './theme'
import {
  DEFAULT_WORKBENCH_PREFERENCES,
  updateWorkbenchPreferences,
  useWorkbenchPreferences,
} from '@shared/workbench/preferences'

interface SettingsPageProps {
  hostId: string | null
  onOpenProviders: (options?: { harness?: string; startAdding?: boolean }) => void
  providersRefreshKey?: number
  wslAddSignal?: number
  onHostsChanged?: () => void
  onHostRemoved?: (hostId: string) => void
}

const LANGUAGES: Array<{ value: Locale; label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'zh-CN', label: '中文' },
  { value: 'de', label: 'Deutsch' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
  { value: 'pt-BR', label: 'Português (Brasil)' },
]

const BLAME_KEY = 'icode.web.inlineBlame'

function updateStatusText(state: UpdateState | null, t: Translator): string {
  if (state === null) return t('Not checked yet')
  switch (state.status) {
    case 'disabled': return t('Updates are unavailable in this build.')
    case 'idle': return t('Not checked yet')
    case 'checking': return t('Checking…')
    case 'not-available': return t('Up to date')
    case 'available': return t('Version {version} is available', { version: state.version ?? '' })
    case 'downloading': return t('Downloading {percent}%', { percent: state.percent ?? 0 })
    case 'downloaded': return t('Version {version} is ready to install', { version: state.version ?? '' })
    case 'error': return state.message ?? t('iCode could not check for updates.')
    default: return t('Not checked yet')
  }
}

function Card({
  title,
  description,
  action,
  children,
}: {
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="rounded-[12px] border border-line bg-panel-raised/35 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold tracking-[-0.005em] text-ink">{title}</h2>
          {description !== undefined ? (
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line/50 py-1.5 text-[11.5px] last:border-b-0">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="min-w-0 truncate text-right text-ink">{children}</span>
    </div>
  )
}

function readBlamePreference(): boolean {
  try {
    return window.localStorage.getItem(BLAME_KEY) !== 'off'
  } catch {
    return true
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function windowsPathToWsl(path: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(path)
  if (match === null) return path
  const drive = match[1] ?? ''
  const rest = match[2] ?? ''
  return `/mnt/${drive.toLowerCase()}/${rest.replaceAll('\\', '/')}`
}

function statusTone(status: Harness['status']): string {
  if (status === 'available') return 'bg-success'
  if (status === 'detection_failed') return 'bg-warning'
  return 'bg-faint'
}

export function SettingsPage({
  hostId,
  onOpenProviders,
  providersRefreshKey = 0,
  wslAddSignal,
  onHostsChanged,
  onHostRemoved,
}: SettingsPageProps) {
  const t = useT()
  const locale = useLocale()
  const workbench = useWorkbenchPreferences()
  const updates = useUpdates()
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference)
  const [motion, setMotion] = useState<MotionPreference>(readMotionPreference)
  const [hosts, setHosts] = useState<Host[]>([])
  const [providers, setProviders] = useState<Provider[]>([])
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [harnessesLoading, setHarnessesLoading] = useState(false)
  const [harnessesError, setHarnessesError] = useState<string | null>(null)
  const [appVersion, setAppVersion] = useState('')
  const [runtime, setRuntime] = useState<{ embedded: boolean; apiOrigin: string | null } | null>(null)
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null)
  const [runtimeBusy, setRuntimeBusy] = useState(false)
  const [runtimeMessage, setRuntimeMessage] = useState<string | null>(null)
  const [runtimeConfirmStop, setRuntimeConfirmStop] = useState(false)
  const [blame, setBlame] = useState(readBlamePreference)
  const [refreshKey, setRefreshKey] = useState(0)
  const [hostsRefresh, setHostsRefresh] = useState(0)
  const [storage, setStorage] = useState<StorageInfo | null>(null)
  const [storageLoading, setStorageLoading] = useState(false)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [storagePath, setStoragePath] = useState('')
  const [storageConfirm, setStorageConfirm] = useState(false)
  const [storageMoving, setStorageMoving] = useState(false)
  const [storageMoveTarget, setStorageMoveTarget] = useState('')
  const [storageMoveError, setStorageMoveError] = useState<string | null>(null)
  const [storageMessage, setStorageMessage] = useState<string | null>(null)
  const [storageCleanupConfirm, setStorageCleanupConfirm] = useState(false)
  const [storageCleanupBusy, setStorageCleanupBusy] = useState(false)
  const [storageRefresh, setStorageRefresh] = useState(0)

  const activeHost = hosts.find((entry) => entry.id === hostId)
    ?? hosts.find((entry) => entry.online)
    ?? hosts[0]
    ?? null
  const shellPlatform = typeof window === 'undefined' ? undefined : window.icodeShell?.platform
  const isLocalStorageHost = activeHost !== null
    && (shellPlatform === 'win32' ? activeHost.platform === 'windows' : shellPlatform === activeHost.platform)

  const refreshRuntimeStatus = () => {
    window.icodeShell?.runtime.status()
      .then((value) => { if (value !== null) setRuntimeStatus(value) })
      .catch(() => undefined)
  }

  const toggleLoginStart = (enabled: boolean) => {
    setRuntimeBusy(true)
    setRuntimeMessage(null)
    window.icodeShell?.runtime.loginStart(enabled)
      .then((result) => {
        setRuntimeStatus((current) => ({ ...(current ?? {}), loginStart: result?.loginStart === true }))
        if (result?.error) setRuntimeMessage(result.error)
      })
      .catch((error: unknown) => {
        setRuntimeMessage(error instanceof Error ? error.message : String(error))
      })
      .finally(() => setRuntimeBusy(false))
  }

  const handoverHost = () => {
    setRuntimeBusy(true)
    setRuntimeMessage(t('Handing over the host… Sessions keep running.'))
    window.icodeShell?.runtime.handoverHost()
      .then((value) => { if (value !== null) setRuntimeStatus(value); setRuntimeMessage(t('Host restarted. Sessions were not interrupted.')) })
      .catch((error: unknown) => setRuntimeMessage(error instanceof Error ? error.message : String(error)))
      .finally(() => setRuntimeBusy(false))
  }

  const stopAndQuit = () => {
    setRuntimeBusy(true)
    void window.icodeShell?.runtime.stopAndQuit()
  }

  useEffect(() => {
    if (activeHost === null) {
      setStorage(null)
      return
    }
    let cancelled = false
    setStorageLoading(true)
    getStorageInfo(activeHost.id)
      .then((info) => {
        if (cancelled) return
        setStorage(info)
        setStoragePath(info.dataDir)
        setStorageError(null)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setStorageError(cause instanceof Error ? cause.message : t('Unable to load storage information.'))
        }
      })
      .finally(() => {
        if (!cancelled) setStorageLoading(false)
      })
    return () => { cancelled = true }
  }, [activeHost?.id, storageRefresh, t])

  useEffect(() => {
    if (!storageMoving || activeHost === null || storageMoveTarget === '') return
    let cancelled = false
    const started = Date.now()
    const timer = window.setInterval(() => {
      void getStorageInfo(activeHost.id)
        .then((info) => {
          if (cancelled) return
          if (info.dataDir === storageMoveTarget) {
            setStorage(info)
            setStoragePath(info.dataDir)
            setStorageMoving(false)
            setStorageConfirm(false)
            setStorageMoveError(null)
            setStorageMessage(t('Data moved to {path}.', { path: info.dataDir }))
            setStorageRefresh((value) => value + 1)
            return
          }
          if (Date.now() - started > 20_000) {
            setStorage(info)
            setStoragePath(info.dataDir)
            setStorageMoving(false)
            setStorageMoveError(t('The move did not complete. The host is still using {path}.', { path: info.dataDir }))
          }
        })
        .catch(() => {
          // The host is offline while the migration runs or restarts.
        })
      if (Date.now() - started > 30 * 60_000) {
        setStorageMoving(false)
        setStorageMoveError(t('The move is taking too long. Check the host logs.'))
      }
    }, 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [storageMoving, activeHost?.id, storageMoveTarget, t])

  async function pickStoragePath(): Promise<void> {
    if (activeHost === null) return
    const picker = typeof window === 'undefined' ? undefined : window.icodeShell?.dialog
    if (picker === undefined) return
    const selected = await picker.pickDirectory({
      title: t('Choose data location'),
      buttonLabel: t('Use this folder'),
      defaultPath: storage?.dataDir,
    })
    if (selected === null) return
    setStoragePath(isLocalStorageHost ? selected : windowsPathToWsl(selected))
  }

  async function startStorageMove(): Promise<void> {
    if (activeHost === null || storagePath.trim() === '') return
    const target = storagePath.trim()
    setStorageMoveTarget(target)
    setStorageMoveError(null)
    setStorageMessage(null)
    setStorageMoving(true)
    try {
      await moveStorage(activeHost.id, target)
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (!/offline|network|fetch|host/i.test(message)) {
        setStorageMoving(false)
        setStorageMoveError(message)
      }
      // A disconnect after the host accepted the move is expected; the poll
      // above waits for it to come back at the new path.
    }
  }

  async function deleteOldStorage(): Promise<void> {
    if (activeHost === null) return
    setStorageCleanupBusy(true)
    try {
      const result = await cleanupStorage(activeHost.id)
      setStorageCleanupConfirm(false)
      setStorageMessage(t('Freed {size}.', { size: formatBytes(result.freedBytes) }))
      setStorageRefresh((value) => value + 1)
    } catch (cause: unknown) {
      setStorageMoveError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStorageCleanupBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers)
      })
      .catch(() => undefined)
    listHosts()
      .then((result) => {
        if (!cancelled) setHosts(result.hosts)
      })
      .catch(() => undefined)
    window.icodeShell?.appVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version)
      })
      .catch(() => undefined)
    window.icodeShell?.runtime.info()
      .then((info) => {
        if (!cancelled && info !== null) {
          setRuntime({ embedded: info.embedded, apiOrigin: info.apiOrigin })
        }
      })
      .catch(() => undefined)
    window.icodeShell?.runtime.status()
      .then((value) => {
        if (!cancelled && value !== null) setRuntimeStatus(value)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [providersRefreshKey, hostsRefresh])

  useEffect(() => {
    if (activeHost === null) {
      setHarnesses([])
      return
    }
    let cancelled = false
    setHarnessesLoading(true)
    setHarnessesError(null)
    listHarnesses(activeHost.id)
      .then((result) => {
        if (!cancelled) setHarnesses(result.harnesses)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setHarnessesError(cause instanceof Error ? cause.message : t('Unable to load agents.'))
        }
      })
      .finally(() => {
        if (!cancelled) setHarnessesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeHost?.id, refreshKey, t])

  function chooseTheme(next: ThemePreference): void {
    setTheme(next)
    setThemePreference(next)
  }

  function chooseMotion(next: MotionPreference): void {
    setMotion(next)
    setMotionPreference(next)
  }

  function resetRecommendedDefaults(): void {
    updateWorkbenchPreferences(DEFAULT_WORKBENCH_PREFERENCES)
    chooseBlame(true)
  }

  function chooseBlame(next: boolean): void {
    setBlame(next)
    try {
      if (next) window.localStorage.removeItem(BLAME_KEY)
      else window.localStorage.setItem(BLAME_KEY, 'off')
    } catch {
      // Per-window preference only.
    }
    window.dispatchEvent(new Event('icode:files-settings-change'))
  }

  const themeOptions: Array<{ value: ThemePreference; label: string }> = [
    { value: 'system', label: t('System') },
    { value: 'dark', label: t('Dark') },
    { value: 'light', label: t('Light') },
  ]

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-5">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[11px] bg-panel-raised text-muted">
          <GearIcon className="h-6 w-6" />
        </span>
        <div className="min-w-0">
          <h1 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{t('Settings')}</h1>
          <p className="truncate text-[11px] text-muted">
            {t('Host and workbench preferences.')}
          </p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1100px] gap-4 px-6 py-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-4">
            <Card
              title={t('Appearance')}
              description={t('Choose how iCode follows the operating system theme.')}
            >
              <div className="inline-flex flex-wrap gap-1 rounded-[8px] border border-line bg-canvas p-1">
                {themeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={theme === option.value}
                    onClick={() => chooseTheme(option.value)}
                    className={`h-8 rounded-[6px] px-2.5 text-[11.5px] transition-colors ${
                      theme === option.value
                        ? 'bg-panel-raised text-ink shadow-[var(--ic-elev-1)]'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </Card>

            <Card
              title={t('Motion')}
              description={t('Chat and progress animations. Reduce motion turns them off.')}
            >
              <div className="inline-flex flex-wrap gap-1 rounded-[8px] border border-line bg-canvas p-1">
                {(['full', 'reduced'] as MotionPreference[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={motion === option}
                    onClick={() => chooseMotion(option)}
                    className={`h-8 rounded-[6px] px-2.5 text-[11.5px] transition-colors ${
                      motion === option
                        ? 'bg-panel-raised text-ink shadow-[var(--ic-elev-1)]'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    {option === 'full' ? t('Full animations') : t('Reduce motion')}
                  </button>
                ))}
              </div>
            </Card>

            <Card title={t('Language')} description={t('The interface language is remembered per window.')}>
              <Select
                size="small"
                value={locale}
                aria-label={t('Language')}
                className="max-w-[280px]"
                onChange={(event) => setLocale(event.target.value as Locale)}
              >
                {LANGUAGES.map((language) => (
                  <option key={language.value} value={language.value}>{language.label}</option>
                ))}
              </Select>
            </Card>

            <Card
              title={t('Agents & Providers')}
              description={activeHost === null
                ? t('No host is connected.')
                : t('Detected agents and the model endpoints used by new sessions.')}
              action={(
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={harnessesLoading}
                    disabled={activeHost === null}
                    onClick={() => setRefreshKey((value) => value + 1)}
                  >
                    {t('Refresh')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onOpenProviders()}>{t('Manage')}</Button>
                </div>
              )}
            >
              {harnessesError !== null ? (
                <p className="text-[11px] text-danger">{harnessesError}</p>
              ) : harnesses.length === 0 ? (
                <p className="text-[11px] text-muted">
                  {harnessesLoading ? t('Checking agents…') : t('No agents detected.')}
                </p>
              ) : (
                <div className="space-y-1">
                  {providers.length === 0 ? (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-[7px] border border-warning/40 bg-warning/5 px-2.5 py-2">
                      <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-warning">
                        {t('No provider configured. Sessions use the machine’s own CLI configuration.')}
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => onOpenProviders({ harness: harnesses[0]?.id, startAdding: true })}
                      >
                        {t('Set up')}
                      </Button>
                    </div>
                  ) : null}
                  {harnesses.map((harness) => {
                    const harnessProviders = providers.filter((provider) => provider.harness === harness.id)
                    return (
                      <div
                        key={harness.id}
                        className="rounded-[7px] border border-line/60 bg-canvas/60 px-2.5 py-2"
                      >
                        <div className="flex items-center gap-2">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusTone(harness.status)}`} aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{harness.label}</span>
                          {harness.version !== undefined ? (
                            <span className="shrink-0 font-mono text-[10px] text-muted">{harness.version}</span>
                          ) : null}
                          <span className="shrink-0 text-[10px] text-muted">
                            {harness.status === 'available' ? t('Available') : t('Unavailable')}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-3.5">
                          {harnessProviders.length === 0 ? (
                            <span className="text-[10.5px] text-faint">{t('No provider configured.')}</span>
                          ) : (
                            harnessProviders.map((provider) => (
                              <span
                                key={provider.id}
                                title={`${provider.baseUrl} · ${provider.model}`}
                                className="inline-flex min-w-0 items-center gap-1 rounded-full border border-line bg-panel px-2 py-0.5 text-[10.5px] text-muted"
                              >
                                <span className="truncate text-ink">{provider.name}</span>
                                <span className="shrink-0 text-faint">{provider.model}</span>
                              </span>
                            ))
                          )}
                          {harnessProviders.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => onOpenProviders({ harness: harness.id, startAdding: true })}
                              className="rounded-full border border-dashed border-line px-2 py-0.5 text-[10.5px] text-muted transition-colors hover:border-accent hover:text-accent"
                            >
                              {t('Set up provider')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenProviders({ harness: harness.id })}
                              className="rounded-full border border-dashed border-line px-2 py-0.5 text-[10.5px] text-muted transition-colors hover:border-accent hover:text-accent"
                            >
                              {t('Manage')}
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>

            <Card
              title={t('Files')}
              description={t('File tree and editor behavior.')}
              action={(
                <Button size="sm" variant="ghost" onClick={resetRecommendedDefaults}>
                  {t('Recommended defaults')}
                </Button>
              )}
            >
              <div className="space-y-2.5">
                <p className="text-[10.5px] leading-relaxed text-muted">
                  {t('Recommended defaults are on. Adjust only what you need.')}
                </p>
                <Checkbox
                  checked={workbench.compactTree}
                  onChange={(event) => updateWorkbenchPreferences({ compactTree: event.target.checked })}
                >
                  {t('Compact file tree rows')}
                </Checkbox>
                <Checkbox
                  checked={workbench.compactFolders}
                  onChange={(event) => updateWorkbenchPreferences({ compactFolders: event.target.checked })}
                >
                  <span className="flex flex-col gap-0.5">
                    <span>{t('Compact folders')}</span>
                    <span className="text-[10.5px] leading-relaxed text-muted">
                      {t('Show a single-child folder chain such as src/features/auth as one row.')}
                    </span>
                  </span>
                </Checkbox>
                <Checkbox
                  checked={workbench.showDecorations}
                  onChange={(event) => updateWorkbenchPreferences({ showDecorations: event.target.checked })}
                >
                  {t('Show Git status decorations')}
                </Checkbox>
                <Checkbox
                  checked={workbench.showDotfiles}
                  onChange={(event) => updateWorkbenchPreferences({ showDotfiles: event.target.checked })}
                >
                  {t('Show dotfiles')}
                </Checkbox>
                <Checkbox
                  checked={workbench.showIgnoredFiles}
                  onChange={(event) => updateWorkbenchPreferences({ showIgnoredFiles: event.target.checked })}
                >
                  {t('Show Git Ignored Files')}
                </Checkbox>
                <Checkbox
                  checked={workbench.autoReveal}
                  onChange={(event) => updateWorkbenchPreferences({ autoReveal: event.target.checked })}
                >
                  {t('Reveal the active file in the tree')}
                </Checkbox>
                <Checkbox
                  checked={workbench.deleteToTrash}
                  onChange={(event) => updateWorkbenchPreferences({ deleteToTrash: event.target.checked })}
                >
                  {t('Move deleted files to the OS trash')}
                </Checkbox>
                <div className="flex items-center justify-between gap-3 border-t border-line/50 pt-2.5">
                  <span className="text-[11.5px] text-muted">{t('Editor font size')}</span>
                  <select
                    value={workbench.editorFontSize}
                    aria-label={t('Editor font size')}
                    onChange={(event) => updateWorkbenchPreferences({ editorFontSize: Number(event.target.value) })}
                    className="h-8 rounded-[6px] border border-line bg-canvas px-2 text-[11.5px] text-ink"
                  >
                    {[11, 12, 13, 14, 15, 16].map((size) => (
                      <option key={size} value={size}>{size}px</option>
                    ))}
                  </select>
                </div>
                <Checkbox
                  checked={workbench.wordWrap}
                  onChange={(event) => updateWorkbenchPreferences({ wordWrap: event.target.checked })}
                >
                  {t('Wrap long editor lines')}
                </Checkbox>
                <Row label={t('Hot exit')}>{t('Open file tabs are restored after a reload')}</Row>
                <Row label={t('Large files')}>{t('Files over 1 MB open read-only')}</Row>
              </div>
            </Card>

            <Card title={t('Source control')} description={t('Diff and blame behavior.')}>
              <div className="space-y-2.5">
                <Checkbox checked={blame} onChange={(event) => chooseBlame(event.target.checked)}>
                  {t('Show inline blame on the caret line')}
                </Checkbox>
                <Checkbox
                  checked={workbench.quickDiffDecorations}
                  onChange={(event) => updateWorkbenchPreferences({ quickDiffDecorations: event.target.checked })}
                >
                  {t('Show quick-diff gutter decorations')}
                </Checkbox>
              </div>
            </Card>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <MobileCard />

            <WslHostsCard
              openAddSignal={wslAddSignal}
              onHostsChanged={() => {
                setHostsRefresh((value) => value + 1)
                onHostsChanged?.()
              }}
              onHostRemoved={onHostRemoved}
            />

            <Card title={t('Host runtime')}>
              {activeHost === null ? (
                <p className="text-[11px] text-muted">{t('No host is connected.')}</p>
              ) : (
                <div>
                  <Row label={t('Host')}>{activeHost.name}</Row>
                  <Row label={t('Platform')}>{activeHost.platform} / {activeHost.arch}</Row>
                  <Row label={t('Agent version')}>{activeHost.version || '—'}</Row>
                  <Row label={t('Status')}>{activeHost.online ? t('Online') : t('Offline')}</Row>
                  <Row label={t('Runtime')}>
                    {runtime === null ? '—' : runtime.embedded ? t('Managed local runtime') : t('External API')}
                  </Row>
                  {runtime?.embedded && runtimeStatus?.current !== undefined && runtimeStatus.current !== null ? (
                    <Row label={t('Runtime version')}>
                      {runtimeStatus.current.supervisorVersion
                        ?? runtimeStatus.current.apiVersion
                        ?? '—'}
                    </Row>
                  ) : null}
                  {runtime?.embedded && runtimeStatus?.runningSessions !== undefined ? (
                    <Row label={t('Live sessions')}>{runtimeStatus.runningSessions}</Row>
                  ) : null}
                  {runtime?.embedded ? (
                    <div className="mt-2 space-y-2 border-t border-line/60 pt-2.5">
                      <Checkbox
                        checked={runtimeStatus?.loginStart === true}
                        disabled={runtimeBusy}
                        onChange={(event) => toggleLoginStart(event.target.checked)}
                      >
                        {t('Start the runtime at login')}
                      </Checkbox>
                      <p className="text-[10.5px] leading-relaxed text-muted">
                        {t('Off by default. The runtime starts on demand when you open iCode; enabling this keeps sessions available right after you sign in.')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="ghost" disabled={runtimeBusy} onClick={handoverHost}>
                          {t('Restart host')}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={runtimeBusy} onClick={refreshRuntimeStatus}>
                          {t('Refresh')}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={runtimeBusy} onClick={() => setRuntimeConfirmStop(true)}>
                          {t('Stop iCode and sessions…')}
                        </Button>
                      </div>
                      {runtimeMessage !== null ? <p className="text-[10.5px] text-muted">{runtimeMessage}</p> : null}
                      {runtimeConfirmStop ? (
                        <div className="rounded-[7px] border border-warning/40 bg-warning/5 px-2.5 py-2">
                          <p className="text-[10.5px] leading-relaxed text-warning">
                            {t('Stop all running sessions and quit iCode? Terminal and chat sessions will stop. This is the only action that ends sessions during a runtime update.')}
                          </p>
                          <div className="mt-2 flex justify-end gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setRuntimeConfirmStop(false)}>{t('Cancel')}</Button>
                            <Button size="sm" variant="primary" onClick={stopAndQuit}>{t('Stop & Quit')}</Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </Card>

            <Card
              title={t('Storage')}
              description={activeHost === null
                ? t('No host is connected.')
                : t('Project, session, and worktree data for this host.')}
              action={storageLoading ? <span className="text-[10.5px] text-muted">{t('Loading…')}</span> : null}
            >
              {storageError !== null ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 text-[11px] text-danger">{storageError}</p>
                  <Button size="sm" variant="ghost" onClick={() => setStorageRefresh((value) => value + 1)}>
                    {t('Retry')}
                  </Button>
                </div>
              ) : storage === null ? (
                <p className="text-[11px] text-muted">{t('No storage information.')}</p>
              ) : (
                <div className="space-y-2.5">
                  <div>
                    <div className="text-[10.5px] text-muted">{t('Data location')}</div>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        value={storagePath}
                        onChange={(event) => setStoragePath(event.target.value)}
                        spellCheck={false}
                        aria-label={t('Data location')}
                        className="h-8 min-w-0 flex-1 rounded-[6px] border border-line bg-canvas px-2 font-mono text-[10.5px] text-ink outline-none focus:border-accent"
                      />
                      <Button size="sm" variant="ghost" onClick={() => void pickStoragePath()}>{t('Browse…')}</Button>
                    </div>
                  </div>
                  <Row label={t('Host data')}>{formatBytes(storage.usage.hostBytes)}</Row>
                  <Row label={t('Worktrees')}>{formatBytes(storage.usage.worktreeBytes)}</Row>
                  <Row label={t('Free on volume')}>{formatBytes(storage.freeBytes)}</Row>
                  {activeHost !== null && activeHost.platform === 'linux' && !isLocalStorageHost && storagePath.startsWith('/mnt/') ? (
                    <p className="text-[10.5px] leading-relaxed text-warning">
                      {t('Data on /mnt is slower than ext4, and the WSL disk image will not shrink automatically after a move.')}
                    </p>
                  ) : null}
                  {storageMoveError !== null ? <p className="text-[11px] text-danger">{storageMoveError}</p> : null}
                  {storageMessage !== null ? <p className="text-[10.5px] text-muted">{storageMessage}</p> : null}
                  {storageMoving ? (
                    <p className="text-[10.5px] leading-relaxed text-muted">
                      {t('Moving data… The host will restart and reconnect when the copy finishes.')}
                    </p>
                  ) : storageConfirm ? (
                    <div className="rounded-[7px] border border-warning/40 bg-warning/5 px-2.5 py-2">
                      <p className="text-[10.5px] leading-relaxed text-warning">
                        {t('Move all data for {host} to {path}? Running sessions will stop and the host will restart. The current data is kept as a backup.', {
                          host: activeHost?.name ?? '',
                          path: storagePath,
                        })}
                      </p>
                      <div className="mt-2 flex justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setStorageConfirm(false)}>{t('Cancel')}</Button>
                        <Button size="sm" variant="primary" onClick={() => void startStorageMove()}>{t('Move data')}</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 border-t border-line/60 pt-2.5">
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={!storage.canMove || storagePath.trim() === '' || storagePath.trim() === storage.dataDir}
                        onClick={() => setStorageConfirm(true)}
                      >
                        {t('Change location…')}
                      </Button>
                      {storage.activeSessions > 0 ? (
                        <span className="text-[10px] text-faint">
                          {t('{count} active session(s) will be stopped.', { count: storage.activeSessions })}
                        </span>
                      ) : null}
                    </div>
                  )}
                  {storage.old !== undefined ? (
                    <div className="border-t border-line/60 pt-2.5">
                      <Row label={t('Previous data')}>
                        {`${storage.old.dataDir} · ${formatBytes(storage.old.sizeBytes)}`}
                      </Row>
                      {storageCleanupConfirm ? (
                        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                          <span className="min-w-0 flex-1 text-[10.5px] text-warning">
                            {t('Delete the previous data? It cannot be recovered.')}
                          </span>
                          <Button size="sm" variant="ghost" onClick={() => setStorageCleanupConfirm(false)}>{t('Keep')}</Button>
                          <Button size="sm" variant="primary" loading={storageCleanupBusy} onClick={() => void deleteOldStorage()}>
                            {t('Delete')}
                          </Button>
                        </div>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => setStorageCleanupConfirm(true)}>{t('Delete old data')}</Button>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </Card>

            <Card title={t('Updates')}>
              <div>
                <Row label={t('Current version')}>{appVersion || '—'}</Row>
                <Row label={t('Status')}>{updateStatusText(updates.state, t)}</Row>
              </div>
              {runtimeStatus?.update?.restricted === true ? (
                <p className="mb-2 rounded-[7px] border border-warning/40 bg-warning/5 px-2.5 py-2 text-[10.5px] leading-relaxed text-warning">
                  {t('This update is required. New sessions and turns are paused until it is installed; running sessions keep running.')}
                </p>
              ) : null}
              {updates.state?.supported === true ? (
                <>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
                    <Checkbox
                      checked={updates.state.autoCheck}
                      onChange={(event) => updates.setAutoCheck(event.target.checked)}
                    >
                      {t('Check for updates automatically')}
                    </Checkbox>
                    {updates.state.status === 'available' ? (
                      <Button size="sm" variant="primary" onClick={updates.download}>
                        {t('Download')}
                      </Button>
                    ) : updates.state.status === 'downloaded' ? (
                      <Button size="sm" variant="primary" onClick={updates.install}>
                        {t('Restart & install')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={updates.state.status === 'checking'}
                        disabled={updates.state.status === 'downloading'}
                        onClick={updates.check}
                      >
                        {t('Check now')}
                      </Button>
                    )}
                  </div>
                  {updates.state.status === 'downloading' && updates.state.percent !== undefined ? (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line/60">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-200"
                        style={{ width: `${Math.max(0, Math.min(100, updates.state.percent))}%` }}
                      />
                    </div>
                  ) : null}
                  <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted">
                    {t('Checks shortly after launch and every six hours. Downloads always require your action.')}
                  </p>
                </>
              ) : (
                <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                  {t('Development builds do not auto-update. Release builds check the configured generic feed and prompt before downloading.')}
                </p>
              )}
            </Card>

          </div>
        </div>
      </div>
    </section>
  )
}
