import { useEffect, useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listProviders } from '@shared/client/api/providers'
import { createSession } from '@shared/client/api/sessions'
import {
  readProviderPreference,
  rememberProviderPreference,
} from '../../providers/provider-preference'
import type { Harness } from '@shared/client/types/harness'
import type { ChatPermissionMode } from '@shared/client/types/session'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  Select,
} from '../../ui'
import type { SessionSelection } from '../tree-model'
import { useT } from '../../../i18n'

const START_WITHOUT_PROMPTS_HARNESSES = new Set([
  'claude',
  'codex',
  'opencode',
  'pi',
])

export interface NewSessionDialogProps {
  open: boolean
  host: Host
  repo: Repo
  worktree: Worktree
  isAdmin: boolean
  onClose: () => void
  onCreated: (selection: SessionSelection, warnings: string[] | null) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

/**
 * The remembered provider for this agent, or machine configuration when none
 * has been explicitly chosen. Never pick a provider just because it exists.
 */
function defaultProviderId(providers: Provider[], harness: string): string {
  const remembered = readProviderPreference(harness)
  if (remembered === '') return ''
  return providers.some((entry) => entry.id === remembered && entry.harness === harness)
    ? remembered
    : ''
}

export function NewSessionDialog({
  open,
  host,
  repo,
  worktree,
  isAdmin,
  onClose,
  onCreated,
}: NewSessionDialogProps) {  const t = useT()

  const formId = useId()
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [providers, setProviders] = useState<Provider[]>([])
  const [harness, setHarness] = useState('')
  const [providerId, setProviderId] = useState('')
  const [surface, setSurface] = useState<'terminal' | 'chat'>('terminal')
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>('full-access')
  const [title, setTitle] = useState('')
  const [approval, setApproval] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setHarness('')
    setProviderId('')
    setSurface('terminal')
    setPermissionMode('full-access')
    setTitle('')
    setApproval(false)
    Promise.all([listHarnesses(host.id), listProviders()])
      .then(([harnessResult, providerResult]) => {
        if (cancelled) return
        const available = harnessResult.harnesses.filter(
          (entry) => entry.status === 'available' && entry.id !== 'shell',
        )
        setHarnesses(available)
        setProviders(providerResult.providers)
        const first = available[0]
        if (first) {
          setHarness(first.id)
          setProviderId(defaultProviderId(providerResult.providers, first.id))
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorText(cause, t('Unable to load agents for this host.')))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host.id, open])

  const matchingProviders = providers.filter((entry) => entry.harness === harness)
  const canStartWithoutPrompts =
    isAdmin &&
    harness !== 'claude' &&
    START_WITHOUT_PROMPTS_HARNESSES.has(harness)
  const alwaysBypassesPermissions = harness === 'claude'
  const canSubmit = harness.length > 0 && !loading && !saving

  function reset(): void {
    setHarness('')
    setProviderId('')
    setSurface('terminal')
    setPermissionMode('full-access')
    setTitle('')
    setApproval(false)
    setError(null)
  }

  function close(): void {
    if (saving) return
    reset()
    onClose()
  }

  function chooseHarness(next: string): void {
    setHarness(next)
    setApproval(false)
    setProviderId(defaultProviderId(providers, next))
    if (harnesses.find((entry) => entry.id === next)?.capabilities.chat !== true) {
      setSurface('terminal')
    }
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    setError(null)
    try {
      const result = await createSession(host.id, worktree.id, {
        harness,
        providerId,
        ...(surface === 'chat' ? { kind: 'chat' as const, permissionMode } : {}),
        ...(title.trim().length > 0 ? { title: title.trim() } : {}),
        ...(surface === 'terminal' && approval && canStartWithoutPrompts
          ? { approvalMode: 'unattended' as const }
          : {}),
      })
      const selection: SessionSelection = {
        kind: 'session',
        host,
        repo,
        worktree,
        session: result.session,
      }
      reset()
      onCreated(selection, result.warnings)
      onClose()
    } catch (cause) {
      setError(errorText(cause, t('The session could not be created.')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={t('New session')}
      description={`${worktree.branch || worktree.path} · ${repo.name || repo.path}`}
      onClose={close}
      footer={(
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
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        {loading ? (
          <p className="text-[11.5px] text-muted">{t('Loading agents and providers…')}</p>
        ) : null}
        <Field label={t('Agent')} required>
          <Select
            size="small"
            value={harness}
            onChange={(event) => chooseHarness(event.target.value)}
            disabled={loading || saving || harnesses.length === 0}
          >
            {harnesses.length === 0 ? <option value="">{t('No agent available')}</option> : null}
            {harnesses.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.label}</option>
            ))}
          </Select>
        </Field>
        {harnesses.find((entry) => entry.id === harness)?.capabilities.chat === true ? (
          <Field label={t('Surface')}>
            <div className="flex gap-1.5">
              <Button
                size="small"
                htmlType="button"
                type={surface === 'terminal' ? 'primary' : 'default'}
                onClick={() => setSurface('terminal')}
                disabled={saving}
              >{t('Terminal')}</Button>
              <Button
                size="small"
                htmlType="button"
                type={surface === 'chat' ? 'primary' : 'default'}
                onClick={() => setSurface('chat')}
                disabled={saving}
              >{t('Chat')}</Button>
            </div>
          </Field>
        ) : null}
        {surface === 'chat' ? (
          <Field label={t('Permissions')} hint={t('Chats default to full access. You can change this later.')}>
            <Select
              size="small"
              value={permissionMode}
              onChange={(event) => setPermissionMode(event.target.value as ChatPermissionMode)}
              disabled={saving}
            >
              {(['ask', 'accept-edits', 'auto', 'full-access'] as ChatPermissionMode[]).map((mode) => (
                <option key={mode} value={mode}>
                  {t(mode === 'ask' ? 'Ask every time' : mode === 'accept-edits' ? 'Accept edits' : mode === 'auto' ? 'Auto' : 'Full access')}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {!loading && harness.length > 0 ? (
          <Field
            label={t('Provider')}
            hint={t('Machine configuration uses this host’s own CLI login and settings.')}
          >
            <Select
              size="small"
              value={providerId}
              onChange={(event) => {
                setProviderId(event.target.value)
                rememberProviderPreference(harness, event.target.value)
              }}
              disabled={loading || saving}
            >
              <option value="">{t('Machine configuration')}</option>
              {matchingProviders.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} · {entry.model}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label={t('Title')} hint={t('Optional.')}>
          <Input
            size="small"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('Fix the sidebar overflow')}
            maxLength={120}
            disabled={saving}
          />
        </Field>
        {surface === 'terminal' && alwaysBypassesPermissions ? (
          <p className="text-[10.5px] leading-snug text-muted">
            {t('Claude Code always starts with bypass permissions.')}
          </p>
        ) : null}
        {canStartWithoutPrompts ? (
          <div className="space-y-1">
            <Checkbox
              checked={approval}
              onChange={(event) => setApproval(event.target.checked)}
              disabled={saving}
            >
              {t('Start without prompts')}
            </Checkbox>
            {approval ? (
              <p className="pl-6 text-[10.5px] leading-snug text-warning">
                {t('Lets the agent run commands, edit files, and load project-local agent files without asking. Only use this with code you trust.')}
              </p>
            ) : null}
          </div>
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
