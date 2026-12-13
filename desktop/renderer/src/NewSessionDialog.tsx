import { useEffect, useId, useState, type FormEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listHarnesses } from '@shared/client/api/harnesses'
import { createProvider, listProviders } from '@shared/client/api/providers'
import { createSession } from '@shared/client/api/sessions'
import { presetsFor } from '@shared/client/provider-presets'
import type { Harness } from '@shared/client/types/harness'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { ChatPermissionMode, Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button, Dialog, Field, Input, Select } from '@shared/ui'

interface NewSessionDialogProps {
  open: boolean
  host: Host | null
  worktree: Worktree | null
  onClose: () => void
  onCreated: (session: Session) => void
}

interface ProviderDraft {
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

function matchingProviders(providers: Provider[], harness: string): Provider[] {
  return providers.filter((entry) => entry.harness === harness)
}

function draftFromPreset(harness: string): ProviderDraft {
  const preset = presetsFor(harness)[0]
  return {
    presetId: preset?.id ?? '',
    name: preset?.name ?? '',
    baseUrl: preset?.baseUrl ?? '',
    model: preset?.model ?? '',
    authStyle: preset?.authStyle ?? (harness === 'claude' ? 'auth_token' : ''),
    apiKey: '',
  }
}

export function NewSessionDialog({
  open,
  host,
  worktree,
  onClose,
  onCreated,
}: NewSessionDialogProps) {
  const formId = useId()
  const [step, setStep] = useState<'session' | 'provider'>('session')
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [providers, setProviders] = useState<Provider[]>([])
  const [harness, setHarness] = useState('')
  const [providerId, setProviderId] = useState('')
  const [surface, setSurface] = useState<'terminal' | 'chat'>('terminal')
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>('full-access')
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !host) return
    let cancelled = false
    setStep('session')
    setError(null)
    setSurface('terminal')
    setPermissionMode('full-access')
    setTitle('')
    setDraft(null)
    setLoading(true)
    Promise.all([listHarnesses(host.id), listProviders()])
      .then(([harnessResult, providerResult]) => {
        if (cancelled) return
        const available = harnessResult.harnesses.filter(
          (entry) => entry.status === 'available' && entry.id !== 'shell',
        )
        setHarnesses(available)
        setProviders(providerResult.providers)
        const first = available[0]
        if (!first) {
          setHarness('')
          setProviderId('')
          return
        }
        setHarness(first.id)
        setProviderId(matchingProviders(providerResult.providers, first.id)[0]?.id ?? '')
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause, 'Unable to load agents for this host.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host, open])

  const matching = matchingProviders(providers, harness)
  const activeHarness = harnesses.find((entry) => entry.id === harness)
  const canStart = harness.length > 0 && providerId.length > 0 && !loading && !saving
  const draftValid =
    draft !== null &&
    draft.name.trim().length > 0 &&
    draft.baseUrl.trim().length > 0 &&
    draft.model.trim().length > 0 &&
    draft.apiKey.trim().length > 0

  function chooseHarness(next: string): void {
    setHarness(next)
    setProviderId(matchingProviders(providers, next)[0]?.id ?? '')
    setError(null)
    if (harnesses.find((entry) => entry.id === next)?.capabilities.chat !== true) {
      setSurface('terminal')
    }
  }

  function close(): void {
    if (saving) return
    setStep('session')
    setDraft(null)
    setError(null)
    onClose()
  }

  function beginProviderSetup(): void {
    setStep('provider')
    setDraft(draftFromPreset(harness))
    setError(null)
  }

  function updateDraft(patch: Partial<ProviderDraft>): void {
    setDraft((current) => (current === null ? null : { ...current, ...patch }))
  }

  function choosePreset(presetId: string): void {
    if (draft === null) return
    const preset = presetsFor(harness).find((entry) => entry.id === presetId)
    if (!preset) {
      updateDraft({ presetId: '' })
      return
    }
    updateDraft({
      presetId,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      authStyle: preset.authStyle ?? (harness === 'claude' ? 'auth_token' : ''),
    })
  }

  async function saveProvider(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!draft || !draftValid || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await createProvider({
        harness,
        name: draft.name.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        ...(harness === 'claude' ? { authStyle: draft.authStyle } : {}),
        apiKey: draft.apiKey.trim(),
      })
      setProviders((current) => [...current, result.provider])
      setProviderId(result.provider.id)
      setDraft(null)
      setStep('session')
    } catch (cause) {
      setError(errorText(cause, 'The provider could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  async function startSession(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!host || !worktree || !canStart) return
    setSaving(true)
    setError(null)
    try {
      const result = await createSession(host.id, worktree.id, {
        harness,
        providerId,
        ...(surface === 'chat' ? { kind: 'chat' as const, permissionMode } : {}),
        ...(title.trim().length > 0 ? { title: title.trim() } : {}),
      })
      onCreated(result.session)
      setStep('session')
      setDraft(null)
      setTitle('')
      onClose()
    } catch (cause) {
      setError(errorText(cause, 'The session could not be created.'))
    } finally {
      setSaving(false)
    }
  }

  const showProviderMissing = !loading && harness.length > 0 && matching.length === 0
  const primaryLabel = step === 'provider' ? 'Save provider' : 'Start session'

  return (
    <Dialog
      open={open}
      title={step === 'provider' ? 'Add a model provider' : 'Start a session'}
      description={
        worktree
          ? `${worktree.branch || worktree.path} · ${activeHarness?.label ?? 'agent'}`
          : 'Select a worktree first.'
      }
      onClose={close}
      footer={
        step === 'provider' ? (
          <>
            <Button type="text" onClick={() => setStep('session')} disabled={saving}>Back</Button>
            <Button
              htmlType="submit"
              form={formId}
              loading={saving}
              disabled={!draftValid}
            >
              {primaryLabel}
            </Button>
          </>
        ) : (
          <>
            <Button type="text" onClick={close} disabled={saving}>Cancel</Button>
            <Button
              htmlType="submit"
              form={formId}
              loading={saving}
              disabled={!canStart}
            >
              {primaryLabel}
            </Button>
          </>
        )
      }
    >
      {step === 'provider' && draft ? (
        <form id={formId} className="space-y-3" onSubmit={(event) => void saveProvider(event)}>
          <Field label="Preset" hint="Optional starting point. Every field stays editable.">
            <Select
              size="small"
              value={draft.presetId}
              onChange={(event) => choosePreset(event.target.value)}
              disabled={saving}
            >
              <option value="">Custom endpoint</option>
              {presetsFor(harness).map((preset) => (
                <option key={preset.id} value={preset.id}>{preset.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Name" required>
            <Input
              size="small"
              value={draft.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
              placeholder="Anthropic API"
              maxLength={80}
              disabled={saving}
            />
          </Field>
          <Field label="Base URL" required>
            <Input
              size="small"
              value={draft.baseUrl}
              onChange={(event) => updateDraft({ baseUrl: event.target.value })}
              placeholder="https://api.anthropic.com"
              spellCheck={false}
              disabled={saving}
            />
          </Field>
          <Field label="Model" required>
            <Input
              size="small"
              value={draft.model}
              onChange={(event) => updateDraft({ model: event.target.value })}
              placeholder="claude-opus-5"
              spellCheck={false}
              disabled={saving}
            />
          </Field>
          {harness === 'claude' ? (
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
            required
            hint="Encrypted by the local API. It is never shown again and never reaches the renderer after saving."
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
        <form id={formId} className="space-y-3" onSubmit={(event) => void startSession(event)}>
          {loading ? <p className="text-[11.5px] text-muted">Loading agents and providers…</p> : null}
          <Field label="Agent" required>
            <Select
              size="small"
              value={harness}
              onChange={(event) => chooseHarness(event.target.value)}
              disabled={loading || saving || harnesses.length === 0}
            >
              {harnesses.length === 0 ? <option value="">No agent available</option> : null}
              {harnesses.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </Select>
          </Field>
          {activeHarness?.capabilities.chat === true ? (
            <Field label="Surface">
              <div className="flex gap-1.5">
                <Button
                  size="small"
                  htmlType="button"
                  type={surface === 'terminal' ? 'primary' : 'default'}
                  onClick={() => setSurface('terminal')}
                  disabled={saving}
                >Terminal</Button>
                <Button
                  size="small"
                  htmlType="button"
                  type={surface === 'chat' ? 'primary' : 'default'}
                  onClick={() => setSurface('chat')}
                  disabled={saving}
                >Chat</Button>
              </div>
            </Field>
          ) : null}
          {surface === 'chat' ? (
            <Field label="Permissions" hint="Chats default to full access. You can change this later.">
              <Select
                size="small"
                value={permissionMode}
                onChange={(event) => setPermissionMode(event.target.value as ChatPermissionMode)}
                disabled={saving}
              >
                {(['ask', 'accept-edits', 'auto', 'full-access'] as ChatPermissionMode[]).map((mode) => (
                  <option key={mode} value={mode}>{mode === 'ask' ? 'Ask every time' : mode === 'accept-edits' ? 'Accept edits' : mode === 'auto' ? 'Auto' : 'Full access'}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          {matching.length > 0 ? (
            <Field label="Model provider">
              <Select
                size="small"
                value={providerId}
                onChange={(event) => setProviderId(event.target.value)}
                disabled={loading || saving}
              >
                {matching.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} · {entry.model}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {showProviderMissing ? (
            <Alert
              type="warning"
              showIcon
              message={`No model provider is configured for ${activeHarness?.label ?? harness}.`}
              description="Add the endpoint and key once; sessions started with this agent will reuse it."
              action={(
                <Button size="small" onClick={beginProviderSetup} disabled={saving}>
                  Set up provider
                </Button>
              )}
            />
          ) : null}
          <Field label="Title" hint="Optional.">
            <Input
              size="small"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Fix the sidebar overflow"
              maxLength={120}
              disabled={saving}
            />
          </Field>
          {error ? <Alert type="error" showIcon message={error} /> : null}
        </form>
      )}
    </Dialog>
  )
}
