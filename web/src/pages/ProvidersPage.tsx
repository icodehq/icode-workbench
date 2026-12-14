import { useEffect, useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { useT } from '../i18n'
import {
  createProvider,
  deleteProvider,
  listProviders,
  updateProvider,
} from '@shared/client/api/providers'
import { PROVIDER_HARNESSES, presetsFor } from '../components/providers/presets'
import {
  readProviderPreference,
  rememberProviderPreference,
} from '@shared/workbench/provider-preference'
import { Alert, Button, Dialog, Field, Input, Select } from '../components/ui'
import type { Provider } from '@shared/client/types/provider'

interface Draft {
  mode: 'create' | 'edit'
  providerId: string | null
  harness: string
  presetId: string
  name: string
  baseUrl: string
  model: string
  apiKey: string
  authStyle: string
}

function emptyDraft(harness: string): Draft {
  return {
    mode: 'create',
    providerId: null,
    harness,
    presetId: '',
    name: '',
    baseUrl: '',
    model: '',
    apiKey: '',
    authStyle: 'auth_token',
  }
}

function draftFrom(provider: Provider): Draft {
  return {
    mode: 'edit',
    providerId: provider.id,
    harness: provider.harness,
    presetId: '',
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: '',
    authStyle: provider.authStyle || 'auth_token',
  }
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

/** Remembered provider first, then the first provider for the agent. */
function resolveDefault(
  matching: Provider[],
  preference: string,
): string {
  if (matching.length === 0) return ''
  if (matching.some((provider) => provider.id === preference)) return preference
  return matching[0]?.id ?? ''
}

function initialPreferences(): Record<string, string> {
  const values: Record<string, string> = {}
  for (const harness of PROVIDER_HARNESSES) {
    values[harness.id] = readProviderPreference(harness.id)
  }
  return values
}

export function ProvidersPage() {
  const t = useT()
  const formId = useId()
  const [providers, setProviders] = useState<Provider[]>([])
  const [preferences, setPreferences] = useState<Record<string, string>>(initialPreferences)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [removingBusy, setRemovingBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [removing, setRemoving] = useState<Provider | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause, t('Unable to load providers.')))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  function updateDraft(patch: Partial<Draft>): void {
    setDraft((current) => (current === null ? null : { ...current, ...patch }))
  }

  function openCreate(harness: string): void {
    setDraft(emptyDraft(harness))
    setError(null)
    setMessage(null)
  }

  function openEdit(provider: Provider): void {
    setDraft(draftFrom(provider))
    setError(null)
    setMessage(null)
  }

  function closeDraft(): void {
    if (saving) return
    setDraft(null)
    setError(null)
  }

  function choosePreset(presetId: string): void {
    if (draft === null) return
    const preset = presetsFor(draft.harness).find((entry) => entry.id === presetId)
    if (preset === undefined) {
      updateDraft({ presetId: '' })
      return
    }
    updateDraft({
      presetId,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      authStyle: preset.authStyle ?? 'auth_token',
    })
  }

  function chooseDefault(harness: string, providerId: string): void {
    rememberProviderPreference(harness, providerId)
    setPreferences((current) => ({ ...current, [harness]: providerId }))
  }

  const draftValid =
    draft !== null
    && draft.name.trim().length > 0
    && draft.baseUrl.trim().length > 0
    && draft.model.trim().length > 0
    && (draft.mode === 'edit' || draft.apiKey.trim().length > 0)

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (draft === null || saving) return
    if (!draftValid) {
      setError(t('Enter a name, base URL, model, and API key.'))
      return
    }
    const apiKey = draft.apiKey.trim()
    setSaving(true)
    setError(null)
    setMessage(null)
    try {
      if (draft.mode === 'create') {
        const wasFirst = !providers.some((provider) => provider.harness === draft.harness)
        const result = await createProvider({
          harness: draft.harness,
          name: draft.name.trim(),
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          ...(draft.harness === 'claude' ? { authStyle: draft.authStyle } : {}),
          apiKey,
        })
        setProviders((current) => [...current, result.provider])
        if (wasFirst) chooseDefault(draft.harness, result.provider.id)
        setDraft(null)
        setMessage(`Added ${result.provider.name}.`)
      } else {
        const result = await updateProvider(draft.providerId ?? '', {
          name: draft.name.trim(),
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          ...(draft.harness === 'claude' ? { authStyle: draft.authStyle } : {}),
          ...(apiKey.length > 0 ? { apiKey } : {}),
        })
        setProviders((current) =>
          current.map((provider) =>
            provider.id === result.provider.id ? result.provider : provider,
          ),
        )
        setDraft(null)
        setMessage(`Updated ${result.provider.name}.`)
      }
    } catch (cause) {
      setError(errorText(cause, t('The provider could not be saved.')))
    } finally {
      setSaving(false)
    }
  }

  async function remove(): Promise<void> {
    if (removing === null || removingBusy) return
    setRemovingBusy(true)
    setError(null)
    setMessage(null)
    try {
      await deleteProvider(removing.id)
      setProviders((current) => current.filter((provider) => provider.id !== removing.id))
      setMessage(t('Removed {name}.', { name: removing.name }))
      setRemoving(null)
    } catch (cause) {
      setError(errorText(cause, t('The provider could not be removed.')))
    } finally {
      setRemovingBusy(false)
    }
  }

  return (
    <section className="max-w-5xl space-y-6">
      <p className="max-w-2xl text-sm text-muted">
        {t('Providers give each agent its model endpoint and key. New sessions use the machine’s own CLI configuration unless a provider is marked for that agent.')}
      </p>

      {error !== null && draft === null && removing === null ? (
        <Alert type="error" showIcon message={error} />
      ) : null}
      {message !== null ? <Alert type="success" showIcon message={message} /> : null}

      {loading ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1].map((row) => (
            <div
              key={row}
              className="h-28 animate-pulse rounded-lg border border-line bg-panel/50 motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : (
        PROVIDER_HARNESSES.map((harness) => {
          const matching = providers.filter((provider) => provider.harness === harness.id)
          const active = resolveDefault(matching, preferences[harness.id] ?? '')
          return (
            <section key={harness.id} className="space-y-2.5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="text-[13px] font-semibold text-ink">{harness.label}</h2>
                  <p className="text-[10.5px] text-muted">{harness.protocol}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => openCreate(harness.id)}>
                  {t('Add provider')}
                </Button>
              </div>

              {matching.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line bg-panel/40 px-4 py-3 text-[11px] text-muted">
                  {t('No provider configured. {name} sessions use the machine’s own CLI configuration.', { name: harness.label })}
                </p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {matching.map((provider) => {
                    const isDefault = provider.id === active
                    return (
                      <article
                        key={provider.id}
                        className="rounded-lg border border-line bg-panel p-3.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h3 className="truncate text-[12.5px] font-medium text-ink">
                                {provider.name}
                              </h3>
                              {isDefault ? (
                                <span className="shrink-0 rounded-full border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[9px] font-medium text-accent">
                                  {t('For new sessions')}
                                </span>
                              ) : null}
                            </div>
                            <p
                              className="mt-0.5 truncate font-mono text-[10.5px] text-muted"
                              title={provider.model}
                            >
                              {provider.model}
                            </p>
                          </div>
                          <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[9px] text-muted">
                            {provider.hasKey ? t('Key set') : t('No key')}
                          </span>
                        </div>
                        <p
                          className="mt-2 truncate text-[10.5px] text-muted"
                          title={provider.baseUrl}
                        >
                          {provider.baseUrl}
                        </p>
                        {harness.id === 'claude' ? (
                          <p className="mt-0.5 text-[10px] text-muted">
                            {provider.authStyle === 'api_key' ? t('API key header') : t('Bearer token')}
                          </p>
                        ) : null}
                        <div className="mt-3 flex flex-wrap items-center justify-end gap-1 border-t border-line pt-2">
                          {!isDefault ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => chooseDefault(harness.id, provider.id)}
                            >
                              {t('Use for new sessions')}
                            </Button>
                          ) : null}
                          <Button size="sm" variant="ghost" onClick={() => openEdit(provider)}>
                            {t('Edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            tone="danger"
                            onClick={() => {
                              setError(null)
                              setMessage(null)
                              setRemoving(provider)
                            }}
                          >
                            {t('Remove')}
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })
      )}

      {draft !== null ? (
        <Dialog
          open
          title={
            draft.mode === 'create'
              ? t('Add {name} provider', { name: PROVIDER_HARNESSES.find((entry) => entry.id === draft.harness)?.label ?? draft.harness })
              : t('Edit {name}', { name: draft.name })
          }
          description={t('Keys are stored encrypted by icode-api and are never returned to this page.')}
          onClose={closeDraft}
          footer={(
            <>
              <Button variant="ghost" onClick={closeDraft} disabled={saving}>{t('Cancel')}</Button>
              <Button
                type="submit"
                form={formId}
                loading={saving}
                disabled={!draftValid || saving}
              >
                {draft.mode === 'create' ? t('Add provider') : t('Save changes')}
              </Button>
            </>
          )}
        >
          <form id={formId} className="space-y-3" onSubmit={(event) => void save(event)}>
            {draft.mode === 'create' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('Agent')} required>
                  <Select
                    size="small"
                    value={draft.harness}
                    onChange={(event) => updateDraft({
                      harness: event.target.value,
                      presetId: '',
                      authStyle: 'auth_token',
                    })}
                    disabled={saving}
                  >
                    {PROVIDER_HARNESSES.map((harness) => (
                      <option key={harness.id} value={harness.id}>{harness.label}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('Start from')} hint={t('Fills the fields; everything stays editable.')}>
                  <Select
                    size="small"
                    value={draft.presetId}
                    onChange={(event) => choosePreset(event.target.value)}
                    disabled={saving}
                  >
                    <option value="">{t('Custom')}</option>
                    {presetsFor(draft.harness).map((preset) => (
                      <option key={preset.id} value={preset.id}>{preset.name}</option>
                    ))}
                  </Select>
                </Field>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('Name')} required>
                <Input
                  size="small"
                  value={draft.name}
                  onChange={(event) => updateDraft({ name: event.target.value })}
                  placeholder="Anthropic API"
                  maxLength={80}
                  disabled={saving}
                />
              </Field>
              <Field label={t('Model')} required>
                <Input
                  size="small"
                  value={draft.model}
                  onChange={(event) => updateDraft({ model: event.target.value })}
                  placeholder="claude-opus-5"
                  maxLength={200}
                  spellCheck={false}
                  disabled={saving}
                />
              </Field>
            </div>

            <Field
              label={t('Base URL')}
              required
              hint={t('An http(s) URL with no query or fragment.')}
            >
              <Input
                size="small"
                value={draft.baseUrl}
                onChange={(event) => updateDraft({ baseUrl: event.target.value })}
                placeholder="https://api.anthropic.com"
                maxLength={2048}
                spellCheck={false}
                disabled={saving}
              />
            </Field>

            {draft.harness === 'claude' ? (
              <Field
                label={t('Auth style')}
                hint={
                  draft.authStyle === 'api_key'
                    ? t('Sends the key as x-api-key. Use for the Anthropic API.')
                    : t('Sends the key as a bearer token. Use for Anthropic-compatible relays.')
                }
              >
                <Select
                  size="small"
                  value={draft.authStyle}
                  onChange={(event) => updateDraft({ authStyle: event.target.value })}
                  disabled={saving}
                >
                  <option value="auth_token">{t('Bearer token')}</option>
                  <option value="api_key">{t('API key header')}</option>
                </Select>
              </Field>
            ) : null}

            <Field
              label={t('API key')}
              required={draft.mode === 'create'}
              hint={
                draft.mode === 'edit'
                  ? t('Leave blank to keep the current key.')
                  : t('Stored encrypted and never shown again.')
              }
            >
              <Input.Password
                value={draft.apiKey}
                onChange={(event) => updateDraft({ apiKey: event.target.value })}
                placeholder={draft.mode === 'edit' ? t('Unchanged') : 'sk-…'}
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                disabled={saving}
              />
            </Field>

            {error !== null ? <Alert type="error" showIcon message={error} /> : null}
          </form>
        </Dialog>
      ) : null}

      {removing !== null ? (
        <Dialog
          open
          title={t('Remove provider')}
          description={`${removing.name} · ${removing.model}`}
          onClose={() => {
            if (!removingBusy) {
              setRemoving(null)
              setError(null)
            }
          }}
          footer={(
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setRemoving(null)
                  setError(null)
                }}
                disabled={removingBusy}
              >
                {t('Cancel')}
              </Button>
              <Button tone="danger" loading={removingBusy} onClick={() => void remove()}>
                {t('Remove provider')}
              </Button>
            </>
          )}
        >
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('Sessions that use this provider cannot start until another provider is added for its agent. Other providers are not affected.')}
          </p>
          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        </Dialog>
      ) : null}
    </section>
  )
}
