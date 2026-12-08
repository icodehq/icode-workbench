import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listProviders } from '@shared/client/api/providers'
import { listRepos } from '@shared/client/api/repos'
import { createSession } from '@shared/client/api/sessions'
import { listWorktrees } from '@shared/client/api/worktrees'
import {
  readProviderPreference,
  rememberProviderPreference,
} from '../components/providers/provider-preference'
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  Select,
} from '../components/ui'
import { useT } from '../i18n'
import { useAuth } from '../state/AuthProvider'
import type { Harness } from '@shared/client/types/harness'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { Session } from '@shared/client/types/session'
import type { WorktreeState } from '@shared/client/types/worktree'
import { optionKey, sortWorktreeOptions, worktreeLabel, type WorktreeOption } from './new-session'

const START_WITHOUT_PROMPTS_HARNESSES = new Set([
  'claude',
  'codex',
  'opencode',
  'pi',
])

interface MobileNewSessionProps {
  open: boolean
  hosts: Host[]
  onClose: () => void
  onCreated: (host: Host, session: Session) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function defaultProviderId(providers: Provider[], harness: string): string {
  const matching = providers.filter((entry) => entry.harness === harness)
  if (matching.length === 0) return ''
  const remembered = readProviderPreference(harness)
  if (matching.some((entry) => entry.id === remembered)) return remembered
  return matching[0]?.id ?? ''
}

/** Every ready-or-not worktree the account can see, flattened across hosts. */
async function loadWorktreeOptions(hosts: Host[]): Promise<WorktreeOption[]> {
  const online = hosts.filter((host) => host.online)
  const groups = await Promise.all(online.map(async (host) => {
    try {
      const repos = (await listRepos(host.id)).repositories
        .filter((repo) => repo.available)
      const lists = await Promise.all(repos.map(async (repo) => {
        try {
          const result = await listWorktrees(host.id, repo.id)
          return result.worktrees.map((worktree) => ({ host, repo, worktree }))
        } catch {
          return []
        }
      }))
      return lists.flat()
    } catch {
      return []
    }
  }))
  return sortWorktreeOptions(groups.flat())
}

/**
 * Phone-side session launcher. Worktree choice is a flat, remote-control-style
 * list across the fleet; the rest is inferred so opening and tapping Start is
 * usually enough.
 */
export function MobileNewSession({
  open,
  hosts,
  onClose,
  onCreated,
}: MobileNewSessionProps) {
  const t = useT()
  const { state: auth } = useAuth()
  const isAdmin = auth.phase === 'ready' && auth.user.role === 'admin'
  const formId = useId()
  const hostsRef = useRef(hosts)
  hostsRef.current = hosts

  const [mode, setMode] = useState<'form' | 'worktree'>('form')
  const [attempt, setAttempt] = useState(0)
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [options, setOptions] = useState<WorktreeOption[] | null>(null)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  const [providers, setProviders] = useState<Provider[]>([])
  const [harnesses, setHarnesses] = useState<Harness[] | null>(null)
  const [harness, setHarness] = useState('')
  const [providerId, setProviderId] = useState('')
  const [harnessError, setHarnessError] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [approval, setApproval] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setMode('form')
    setSelectedKey(null)
    setProviders([])
    setHarnesses(null)
    setHarness('')
    setProviderId('')
    setHarnessError(null)
    setTitle('')
    setApproval(false)
    setError(null)
    setSaving(false)
    setOptions(null)
    setOptionsError(null)
    setLoadingOptions(true)
    Promise.all([listProviders(), loadWorktreeOptions(hostsRef.current)])
      .then(([providerResult, loaded]) => {
        if (cancelled) return
        setProviders(providerResult.providers)
        setOptions(loaded)
        const firstReady = loaded.find((entry) => entry.worktree.state === 'ready')
        setSelectedKey(firstReady !== undefined ? optionKey(firstReady) : null)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setOptions([])
          setOptionsError(errorText(cause, t('Unable to load worktrees.')))
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingOptions(false)
      })
    return () => {
      cancelled = true
    }
  }, [attempt, open, t])

  const selected = options?.find((entry) => optionKey(entry) === selectedKey) ?? null
  const selectedHostId = selected?.host.id ?? ''
  const readyOptions = (options ?? []).filter((entry) => entry.worktree.state === 'ready')

  useEffect(() => {
    if (!open || selectedHostId === '') return
    let cancelled = false
    setHarnesses(null)
    setHarness('')
    setProviderId('')
    setHarnessError(null)
    listHarnesses(selectedHostId)
      .then((result) => {
        if (cancelled) return
        const available = result.harnesses.filter(
          (entry) => entry.status === 'available' && entry.id !== 'shell',
        )
        setHarnesses(available)
        setHarness(available[0]?.id ?? '')
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setHarnesses([])
        setHarnessError(errorText(cause, t('Unable to load agents for this host.')))
      })
    return () => {
      cancelled = true
    }
  }, [open, selectedHostId, t])

  // Fill in a provider once providers and the harness are both known, and drop
  // one that belongs to a harness we are no longer starting.
  useEffect(() => {
    if (!open || harness === '') return
    const matching = providers.filter((entry) => entry.harness === harness)
    if (matching.length === 0) {
      if (providerId !== '') setProviderId('')
      return
    }
    if (!matching.some((entry) => entry.id === providerId)) {
      setProviderId(defaultProviderId(providers, harness))
    }
  }, [harness, open, providerId, providers])

  const matchingProviders = providers.filter((entry) => entry.harness === harness)
  const activeHarness = (harnesses ?? []).find((entry) => entry.id === harness)
  const canStartWithoutPrompts =
    isAdmin &&
    harness !== 'claude' &&
    START_WITHOUT_PROMPTS_HARNESSES.has(harness)
  const alwaysBypassesPermissions = harness === 'claude'
  const canSubmit =
    selected !== null &&
    selected.worktree.state === 'ready' &&
    harness.length > 0 &&
    providerId.length > 0 &&
    harnesses !== null &&
    !loadingOptions &&
    !saving

  function chooseHarness(next: string): void {
    setHarness(next)
    setApproval(false)
    setProviderId(defaultProviderId(providers, next))
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!canSubmit || selected === null) return
    setSaving(true)
    setError(null)
    try {
      const result = await createSession(selected.host.id, selected.worktree.id, {
        harness,
        providerId,
        ...(title.trim().length > 0 ? { title: title.trim() } : {}),
        ...(approval && canStartWithoutPrompts
          ? { approvalMode: 'unattended' as const }
          : {}),
      })
      onCreated(selected.host, result.session)
      onClose()
    } catch (cause) {
      setError(errorText(cause, t('The session could not be created.')))
    } finally {
      setSaving(false)
    }
  }

  function stateNote(state: WorktreeState): string | null {
    switch (state) {
      case 'creating':
        return t('Creating…')
      case 'removing':
        return t('Removing…')
      case 'missing':
        return t('Missing')
      case 'inconsistent':
        return t('Inconsistent')
      default:
        return null
    }
  }

  function close(): void {
    if (saving) return
    onClose()
  }

  return (
    <Dialog
      open={open}
      title={mode === 'worktree' ? t('Choose a worktree') : t('New session')}
      description={mode === 'form' && selected !== null
        ? `${worktreeLabel(selected)} · ${selected.repo.name}`
        : undefined}
      closeLabel={t('Close')}
      onClose={close}
      footer={mode === 'worktree' ? (
        <Button type="text" onClick={() => setMode('form')}>{t('Back')}</Button>
      ) : (
        <>
          <Button type="text" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            htmlType="submit"
            form={formId}
            loading={saving}
            disabled={!canSubmit}
          >
            {t('Start session')}
          </Button>
        </>
      )}
    >
      {mode === 'worktree' ? (
        <div className="space-y-3">
          {loadingOptions ? (
            <div className="space-y-2" aria-label={t('Loading worktrees…')}>
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-14 animate-pulse rounded-lg bg-panel-raised/60 motion-reduce:animate-none" />
              ))}
            </div>
          ) : optionsError !== null ? (
            <Alert
              type="error"
              showIcon
              message={optionsError}
              action={(
                <Button size="small" type="text" onClick={() => setAttempt((value) => value + 1)}>
                  {t('Retry')}
                </Button>
              )}
            />
          ) : readyOptions.length === 0 ? (
            <Alert
              type="warning"
              showIcon
              message={t('No worktrees are ready on your hosts.')}
              description={t('Add a repository from the desktop app, then try again.')}
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              {readyOptions.map((entry) => {
                const key = optionKey(entry)
                const active = key === selectedKey
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedKey(key)
                      setMode('form')
                    }}
                    className="flex min-h-14 w-full items-center gap-3 border-t border-line px-3 py-2 text-left transition-colors first:border-t-0 active:bg-panel-raised"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-ink">
                        {worktreeLabel(entry)}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted">
                        {entry.repo.name} · {entry.host.name}
                        {entry.worktree.kind === 'primary' ? ` · ${t('Primary')}` : ''}
                      </span>
                    </span>
                    {active ? (
                      <svg className="h-4 w-4 shrink-0 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m5 12 4.5 4.5L19 7" />
                      </svg>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}

          {(options ?? []).some((entry) => entry.worktree.state !== 'ready') ? (
            <div className="overflow-hidden rounded-lg border border-dashed border-line">
              {(options ?? [])
                .filter((entry) => entry.worktree.state !== 'ready')
                .map((entry) => (
                  <div
                    key={optionKey(entry)}
                    className="flex min-h-12 items-center gap-3 border-t border-line px-3 py-2 first:border-t-0"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-muted">{worktreeLabel(entry)}</span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted">
                        {entry.repo.name} · {entry.host.name}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10px] text-muted">
                      {stateNote(entry.worktree.state)}
                    </span>
                  </div>
                ))}
            </div>
          ) : null}
        </div>
      ) : (
        <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
          {loadingOptions ? (
            <p className="text-[11.5px] text-muted">{t('Loading worktrees…')}</p>
          ) : optionsError !== null ? (
            <Alert
              type="error"
              showIcon
              message={optionsError}
              action={(
                <Button size="small" type="text" onClick={() => setAttempt((value) => value + 1)}>
                  {t('Retry')}
                </Button>
              )}
            />
          ) : readyOptions.length === 0 ? (
            <Alert
              type="warning"
              showIcon
              message={t('No worktrees are ready on your hosts.')}
              description={t('Add a repository from the desktop app, then try again.')}
            />
          ) : null}

          <Field label={t('Worktree')} required>
            <button
              type="button"
              onClick={() => setMode('worktree')}
              disabled={loadingOptions || readyOptions.length === 0}
              className="flex min-h-12 w-full items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-left transition-colors active:bg-panel-raised disabled:opacity-55"
            >
              <span className="min-w-0 flex-1">
                {selected !== null ? (
                  <>
                    <span className="block truncate text-[13px] text-ink">{worktreeLabel(selected)}</span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-muted">
                      {selected.repo.name} · {selected.host.name}
                    </span>
                  </>
                ) : (
                  <span className="block truncate py-2 text-[13px] text-muted">
                    {t('Choose a worktree')}
                  </span>
                )}
              </span>
              <span aria-hidden="true" className="shrink-0 text-[17px] leading-none text-muted">›</span>
            </button>
          </Field>

          <Field label={t('Agent')} required>
            <Select
              value={harness}
              onChange={(event) => chooseHarness(event.target.value)}
              disabled={loadingOptions || saving || harnesses === null || harnesses.length === 0}
            >
              {harness === '' ? (
                <option value="">
                  {harnesses === null ? t('Loading agents and providers…') : t('No agent available')}
                </option>
              ) : null}
              {(harnesses ?? []).map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </Select>
          </Field>

          {harnessError !== null ? <Alert type="error" showIcon message={harnessError} /> : null}

          {matchingProviders.length > 1 ? (
            <Field label={t('Provider')}>
              <Select
                value={providerId}
                onChange={(event) => {
                  setProviderId(event.target.value)
                  rememberProviderPreference(harness, event.target.value)
                }}
                disabled={saving}
              >
                {matchingProviders.map((entry) => (
                  <option key={entry.id} value={entry.id}>{entry.name} · {entry.model}</option>
                ))}
              </Select>
            </Field>
          ) : null}

          {!loadingOptions && harnesses !== null && harness.length > 0 && matchingProviders.length === 0 ? (
            <Alert
              type="warning"
              showIcon
              message={t('No model provider is configured for {name}.', {
                name: activeHarness?.label ?? harness,
              })}
              description={
                isAdmin
                  ? t('Add one in Settings → Providers, then start the session.')
                  : t('Ask an administrator to add one in Settings → Providers.')
              }
            />
          ) : null}

          <Field label={t('Title')} hint={t('Optional.')}>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('Fix the sidebar overflow')}
              maxLength={120}
              disabled={saving}
            />
          </Field>

          {alwaysBypassesPermissions ? (
            <p className="text-[10.5px] leading-snug text-muted">
              {t('Claude Code always starts with bypass permissions.')}
            </p>
          ) : null}

          {canStartWithoutPrompts ? (
            <div className="py-1">
              <Checkbox
                checked={approval}
                onChange={(event) => setApproval(event.target.checked)}
                disabled={saving}
              >
                {t('Start without prompts')}
              </Checkbox>
              {approval ? (
                <p className="mt-1 pl-6 text-[10.5px] leading-snug text-warning">
                  {t('Lets the agent run commands, edit files, and load project-local agent files without asking. Only use this with code you trust.')}
                </p>
              ) : null}
            </div>
          ) : null}

          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        </form>
      )}
    </Dialog>
  )
}
