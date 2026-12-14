import { useEffect, useId, useState, type FormEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  createProvider,
  deleteProvider,
  listProviders,
  probeProvider,
  updateProvider,
} from '@shared/client/api/providers'
import {
  PROVIDER_HARNESSES,
  presetsFor,
} from '@shared/client/provider-presets'
import type { Provider, ProviderProbe } from '@shared/client/types/provider'
import { Alert, Button, Dialog, Field, Input, Select } from '@shared/ui'

interface ProvidersDialogProps {
  open: boolean
  hostId: string | null
  initialHarness?: string
  startAdding?: boolean
  onClose: () => void
}

interface Draft {
  providerId: string | null
  harness: string
  presetId: string
  name: string
  baseUrl: string
  model: string
  authStyle: string
  apiKey: string
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function harnessLabel(harness: string): string {
  return PROVIDER_HARNESSES.find((entry) => entry.id === harness)?.label ?? harness
}

function draftFor(harness: string): Draft {
  const preset = presetsFor(harness)[0]
  return {
    providerId: null,
    harness,
    presetId: preset?.id ?? '',
    name: preset?.name ?? '',
    baseUrl: preset?.baseUrl ?? '',
    model: preset?.model ?? '',
    authStyle: preset?.authStyle ?? (harness === 'claude' ? 'auth_token' : ''),
    apiKey: '',
  }
}

function draftFrom(provider: Provider): Draft {
  return {
    providerId: provider.id,
    harness: provider.harness,
    presetId: '',
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    authStyle: provider.authStyle || (provider.harness === 'claude' ? 'auth_token' : ''),
    apiKey: '',
  }
}

export function ProvidersDialog({ open, hostId, initialHarness, startAdding = false, onClose }: ProvidersDialogProps) {
  const formId = useId()
  const [providers, setProviders] = useState<Provider[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [mode, setMode] = useState<'list' | 'form'>('list')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [probes, setProbes] = useState<Record<string, ProviderProbe>>({})
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)

  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    setError(null)
    setNotice(null)
    setMode(startAdding && initialHarness !== undefined ? 'form' : 'list')
    setDraft(startAdding && initialHarness !== undefined ? draftFor(initialHarness) : null)
    setProbes({})
    setRemovingId(null)
    listProviders()
      .then((result) => {
        if (alive) setProviders(result.providers)
      })
      .catch((cause) => {
        if (alive) setError(errorText(cause, 'Providers could not be loaded.'))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [initialHarness, open, startAdding])

  function close(): void {
    if (saving || removing) return
    onClose()
  }

  function beginAdd(): void {
    setDraft(draftFor(initialHarness ?? 'claude'))
    setMode('form')
    setError(null)
    setNotice(null)
  }

  function beginEdit(provider: Provider): void {
    setDraft(draftFrom(provider))
    setMode('form')
    setError(null)
    setNotice(null)
  }

  function updateDraft(patch: Partial<Draft>): void {
    setDraft((current) => (current === null ? null : { ...current, ...patch }))
  }

  function chooseHarness(harness: string): void {
    setDraft(draftFor(harness))
  }

  function choosePreset(presetId: string): void {
    if (draft === null) return
    const preset = presetsFor(draft.harness).find((entry) => entry.id === presetId)
    if (!preset) {
      updateDraft({ presetId: '' })
      return
    }
    updateDraft({
      presetId,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      authStyle: preset.authStyle ?? (draft.harness === 'claude' ? 'auth_token' : ''),
    })
  }

  const visibleProviders = initialHarness === undefined
    ? providers
    : providers.filter((provider) => provider.harness === initialHarness)
  const creating = draft?.providerId === null
  const draftValid =
    draft !== null &&
    draft.name.trim().length > 0 &&
    draft.baseUrl.trim().length > 0 &&
    draft.model.trim().length > 0 &&
    (!creating || draft.apiKey.trim().length > 0)

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!draft || !draftValid || saving) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      if (draft.providerId === null) {
        const result = await createProvider({
          harness: draft.harness,
          name: draft.name.trim(),
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          ...(draft.harness === 'claude' ? { authStyle: draft.authStyle } : {}),
          apiKey: draft.apiKey.trim(),
        })
        setProviders((current) => [...current, result.provider])
        setNotice(`Added ${result.provider.name}.`)
      } else {
        const result = await updateProvider(draft.providerId, {
          name: draft.name.trim(),
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          ...(draft.harness === 'claude' ? { authStyle: draft.authStyle } : {}),
          ...(draft.apiKey.trim().length > 0 ? { apiKey: draft.apiKey.trim() } : {}),
        })
        setProviders((current) =>
          current.map((provider) => (provider.id === result.provider.id ? result.provider : provider)),
        )
        setProbes((current) => {
          const next = { ...current }
          delete next[result.provider.id]
          return next
        })
        setNotice(`Updated ${result.provider.name}.`)
      }
      setDraft(null)
      setMode('list')
    } catch (cause) {
      setError(errorText(cause, 'The provider could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  async function test(provider: Provider): Promise<void> {
    if (!hostId || probingId !== null) return
    setProbingId(provider.id)
    setError(null)
    try {
      const result = await probeProvider(hostId, provider.id)
      setProbes((current) => ({ ...current, [provider.id]: result.probe }))
    } catch (cause) {
      setProbes((current) => ({
        ...current,
        [provider.id]: {
          ok: false,
          code: 'request_failed',
          status: 0,
          latencyMs: 0,
          message: errorText(cause, 'The provider could not be probed.'),
        },
      }))
    } finally {
      setProbingId(null)
    }
  }

  async function remove(provider: Provider): Promise<void> {
    if (removing) return
    setRemoving(true)
    setError(null)
    setNotice(null)
    try {
      await deleteProvider(provider.id)
      setProviders((current) => current.filter((entry) => entry.id !== provider.id))
      setProbes((current) => {
        const next = { ...current }
        delete next[provider.id]
        return next
      })
      setRemovingId(null)
      setNotice(`Removed ${provider.name}.`)
    } catch (cause) {
      setError(errorText(cause, 'The provider could not be removed.'))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={mode === 'form'
        ? (creating ? 'Add a provider' : 'Edit provider')
        : initialHarness === undefined
          ? 'Providers'
          : `${harnessLabel(initialHarness)} providers`}
      description={
        mode === 'form'
          ? 'The key is encrypted by the local API and is never shown again.'
          : 'Model endpoints used by new sessions.'
      }
      onClose={close}
      footer={
        mode === 'form' ? (
          <>
            <Button variant="ghost" onClick={() => {
              setMode('list')
              setError(null)
            }} disabled={saving}>Back</Button>
            <Button type="submit" form={formId} loading={saving} disabled={!draftValid}>
              Save provider
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>Close</Button>
            <Button variant="primary" onClick={beginAdd}>Add provider</Button>
          </>
        )
      }
    >
      {mode === 'form' && draft ? (
        <form id={formId} className="space-y-3" onSubmit={(event) => void save(event)}>
          <Field label="Agent" required>
            <Select
              size="small"
              value={draft.harness}
              onChange={(event) => chooseHarness(event.target.value)}
              disabled={saving || draft.providerId !== null}
            >
              {PROVIDER_HARNESSES.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Preset" hint="Optional starting point. Every field stays editable.">
            <Select
              size="small"
              value={draft.presetId}
              onChange={(event) => choosePreset(event.target.value)}
              disabled={saving}
            >
              <option value="">Custom endpoint</option>
              {presetsFor(draft.harness).map((preset) => (
                <option key={preset.id} value={preset.id}>{preset.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Name" required>
            <Input
              size="small"
              value={draft.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
              maxLength={80}
              disabled={saving}
            />
          </Field>
          <Field label="Base URL" required>
            <Input
              size="small"
              value={draft.baseUrl}
              onChange={(event) => updateDraft({ baseUrl: event.target.value })}
              spellCheck={false}
              disabled={saving}
            />
          </Field>
          <Field label="Model" required>
            <Input
              size="small"
              value={draft.model}
              onChange={(event) => updateDraft({ model: event.target.value })}
              spellCheck={false}
              disabled={saving}
            />
          </Field>
          {draft.harness === 'claude' ? (
            <Field label="Auth style">
              <Select
                size="small"
                value={draft.authStyle}
                onChange={(event) => updateDraft({ authStyle: event.target.value })}
                disabled={saving}
              >
                <option value="auth_token">Auth token (ANTHROPIC_AUTH_TOKEN)</option>
                <option value="api_key">API key (x-api-key)</option>
              </Select>
            </Field>
          ) : null}
          <Field
            label="API key"
            required={creating}
            hint={creating ? 'Stored encrypted and never returned to the renderer.' : 'Leave blank to keep the current key.'}
          >
            <Input
              size="small"
              type="password"
              autoComplete="off"
              value={draft.apiKey}
              onChange={(event) => updateDraft({ apiKey: event.target.value })}
              disabled={saving}
            />
          </Field>
          {error ? <Alert type="error" showIcon message={error} /> : null}
        </form>
      ) : (
        <div className="space-y-2">
          {error ? <Alert type="error" showIcon message={error} /> : null}
          {notice ? <Alert type="success" showIcon message={notice} /> : null}
          {loading ? <p className="text-[11.5px] text-muted">Loading providers…</p> : null}
          {!loading && visibleProviders.length === 0 ? (
            <p className="text-[11.5px] leading-5 text-muted">
              No providers yet. Add an endpoint and key before starting a session.
            </p>
          ) : null}
          {visibleProviders.map((provider) => {
            const probe = probes[provider.id]
            return (
              <div key={provider.id} className="rounded-md border border-line bg-panel-raised p-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] text-ink">{provider.name}</div>
                    <div className="truncate text-[10.5px] text-faint">
                      {harnessLabel(provider.harness)} · {provider.model}
                    </div>
                    <div className="truncate font-mono text-[9.5px] text-faint" title={provider.baseUrl}>
                      {provider.baseUrl}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => void test(provider)}
                      disabled={!hostId || probingId !== null}
                      className="rounded px-1 py-0.5 text-[10px] text-muted hover:bg-panel hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                    >
                      {probingId === provider.id ? 'Testing…' : 'Test'}
                    </button>
                    <button
                      type="button"
                      onClick={() => beginEdit(provider)}
                      className="rounded px-1 py-0.5 text-[10px] text-muted hover:bg-panel hover:text-ink"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemovingId(provider.id)}
                      className="rounded px-1 py-0.5 text-[10px] text-muted hover:bg-danger/10 hover:text-danger"
                    >
                      Remove
                    </button>
                  </div>
                </div>
                {probe ? (
                  <p className={`mt-1 text-[10px] ${probe.ok ? 'text-success' : 'text-danger'}`}>
                    {probe.ok
                      ? `OK · ${probe.latencyMs} ms`
                      : `${probe.code}: ${probe.message}`}
                  </p>
                ) : null}
                {removingId === provider.id ? (
                  <div className="mt-2 flex items-center gap-2 rounded border border-danger/40 bg-danger/10 px-2 py-1.5">
                    <span className="min-w-0 flex-1 text-[10.5px] text-danger">
                      Remove {provider.name}? Sessions that use it will fail on restart.
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => setRemovingId(null)} disabled={removing}>Cancel</Button>
                    <Button size="sm" variant="primary" tone="danger" loading={removing} onClick={() => void remove(provider)}>
                      Remove
                    </Button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}
