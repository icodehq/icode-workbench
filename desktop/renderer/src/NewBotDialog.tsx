import { useEffect, useId, useState, type FormEvent } from 'react'
import { listHarnesses } from '@shared/client/api/harnesses'
import { createBot } from '@shared/client/api/bots'
import { listProviders } from '@shared/client/api/providers'
import type { Bot } from '@shared/client/types/bot'
import type { ChatPermissionMode } from '@shared/client/types/session'
import type { Harness } from '@shared/client/types/harness'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import { BotAvatarPicker } from '@shared/bot/BotAvatar'
import { defaultBotAvatar, legacyAvatarFor } from '@shared/bot/identity'
import type { AccentId, SpriteId } from '@shared/bot/identity'
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '@shared/ui'
import { FolderPicker } from '@shared/workbench/actions/FolderPicker'
import type { BotEntry } from './use-bot-directory'
import {
  defaultBotProviderId,
  defaultPermissionMode,
  describeBotError,
  joinWorkspacePath,
  permissionModesFor,
  slugifyBotName,
  suggestedBotId,
  supportsInstructions,
} from './bot/form'
import { useT } from './i18n'

export interface NewBotDialogProps {
  open: boolean
  hosts: Host[]
  entries: BotEntry[]
  workspaceRootByHost: Record<string, string>
  localHostId: string | null
  onClose: () => void
  onCreated: (hostId: string, bot: Bot) => void
}

function chooseDefaultHost(
  hosts: Host[],
  localHostId: string | null,
  preferredHostId: string | null,
): string {
  const online = hosts.filter((host) => host.online)
  const local = online.find((host) => host.id === localHostId)
  if (local !== undefined) return local.id
  const preferred = online.find((host) => host.id === preferredHostId)
  if (preferred !== undefined) return preferred.id
  if (online[0] !== undefined) return online[0].id
  return preferredHostId ?? hosts[0]?.id ?? ''
}

function hostOptionLabel(host: Host, localHostId: string | null, t: (key: string) => string): string {
  const parts = [host.name]
  if (host.id === localHostId) parts.push(t('Local'))
  if (!host.online) parts.push(t('Offline'))
  return parts.join(' · ')
}

export function NewBotDialog({
  open,
  hosts,
  entries,
  workspaceRootByHost,
  localHostId,
  onClose,
  onCreated,
}: NewBotDialogProps) {
  const t = useT()
  const formId = useId()
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [sprite, setSprite] = useState<SpriteId>('chevron')
  const [accent, setAccent] = useState<AccentId>('cobalt')
  const [avatarTouched, setAvatarTouched] = useState(false)
  const [instructions, setInstructions] = useState('')
  const [hostId, setHostId] = useState('')
  const [harness, setHarness] = useState('')
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>('ask')
  const [providerId, setProviderId] = useState('')
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [harnessesLoading, setHarnessesLoading] = useState(false)
  const [harnessError, setHarnessError] = useState<string | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [pathTouched, setPathTouched] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [browsing, setBrowsing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setRole('')
    setSprite('chevron')
    setAccent('cobalt')
    setAvatarTouched(false)
    setInstructions('')
    setHostId(chooseDefaultHost(hosts, localHostId, null))
    setHarness('')
    setPermissionMode('ask')
    setProviderId('')
    setPathTouched(false)
    setPathInput('')
    setBrowsing(false)
    setError(null)
    setSaving(false)
    setHarnessError(null)
    // Reset once per opening; host list changes while open keep the user's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    setHostId((current) => (
      current !== '' && hosts.some((host) => host.id === current && host.online)
        ? current
        : chooseDefaultHost(hosts, localHostId, current === '' ? null : current)
    ))
  }, [open, hosts, localHostId])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setProviders([])
    listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers)
      })
      .catch(() => {
        if (!cancelled) setProviders([])
      })
    return () => { cancelled = true }
  }, [open])

  useEffect(() => {
    if (!open || hostId === '') {
      setHarnesses([])
      setHarnessError(null)
      setHarnessesLoading(false)
      return
    }
    let cancelled = false
    setHarnessesLoading(true)
    setHarnessError(null)
    setHarnesses([])
    setHarness('')
    listHarnesses(hostId)
      .then((result) => {
        if (cancelled) return
        const available = result.harnesses.filter(
          (entry) => entry.status === 'available' && entry.capabilities.chat === true,
        )
        setHarnesses(available)
        setHarness(available[0]?.id ?? '')
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setHarnesses([])
        setHarnessError(describeBotError(cause, t('Unable to load agents for this host.'), t))
      })
      .finally(() => {
        if (!cancelled) setHarnessesLoading(false)
      })
    return () => { cancelled = true }
  }, [hostId, open, t])

  const selectedHost = hosts.find((host) => host.id === hostId)
  const selectedHarness = harnesses.find((entry) => entry.id === harness)

  useEffect(() => {
    if (!open) return
    setPermissionMode((current) => {
      if (selectedHarness === undefined) return 'ask'
      return permissionModesFor(selectedHarness).includes(current)
        ? current
        : defaultPermissionMode(selectedHarness)
    })
  }, [open, selectedHarness])

  useEffect(() => {
    if (!open) return
    setProviderId(harness === '' ? '' : defaultBotProviderId(providers, harness))
  }, [open, harness, providers])

  const hostEntries = entries.filter((entry) => entry.host.id === hostId)
  const workspaceRoot = workspaceRootByHost[hostId] ?? ''
  const suggestedId = name.trim() === '' ? '' : suggestedBotId(
    name,
    hostEntries.map((entry) => entry.bot.id),
  )
  const suggestedPath = suggestedId !== '' && workspaceRoot !== ''
    ? joinWorkspacePath(workspaceRoot, suggestedId)
    : ''

  // Suggest a deterministic sprite for a new Bot (known crew names map to
  // their sprite) until the person picks one explicitly.
  useEffect(() => {
    if (!open || avatarTouched) return
    if (suggestedId === '' && name.trim() === '') return
    const next = defaultBotAvatar(name, role, suggestedId)
    setSprite((current) => (current === next.sprite ? current : next.sprite))
    setAccent((current) => (current === next.accent ? current : next.accent))
  }, [open, avatarTouched, name, role, suggestedId])
  const pathValue = pathTouched ? pathInput : suggestedPath
  const pathPlaceholder = workspaceRoot !== ''
    ? joinWorkspacePath(workspaceRoot, `bot_${slugifyBotName(name || 'name')}`)
    : t('Default folder on this host')

  const instructionsPresent = instructions.trim() !== ''
  const instructionsSupported = selectedHarness === undefined
    ? true
    : supportsInstructions(selectedHarness)
  const instructionsOk = !instructionsPresent || instructionsSupported
  const canSubmit = !saving
    && !harnessesLoading
    && selectedHost?.online === true
    && name.trim() !== ''
    && selectedHarness !== undefined
    && instructionsOk

  function close(): void {
    if (saving) return
    onClose()
  }

  function chooseHarness(next: string): void {
    setHarness(next)
    const entry = harnesses.find((item) => item.id === next)
    if (entry !== undefined) {
      const modes = permissionModesFor(entry)
      if (!modes.includes(permissionMode)) setPermissionMode(defaultPermissionMode(entry))
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!canSubmit || selectedHarness === undefined || hostId === '') return
    setSaving(true)
    setError(null)
    try {
      const modes = permissionModesFor(selectedHarness)
      const mode = modes.includes(permissionMode) ? permissionMode : defaultPermissionMode(selectedHarness)
      const legacyAvatar = legacyAvatarFor(sprite, accent)
      const result = await createBot(hostId, {
        name: name.trim(),
        ...(role.trim() !== '' ? { role: role.trim() } : {}),
        avatarSprite: sprite,
        avatarAccent: accent,
        avatarShape: legacyAvatar.shape,
        avatarColor: legacyAvatar.color,
        harness: harness,
        ...(providerId !== '' ? { providerId } : {}),
        permissionMode: mode,
        ...(instructionsPresent ? { instructions } : {}),
        ...(pathTouched && pathInput.trim() !== '' ? { workspacePath: pathInput.trim() } : {}),
      })
      onCreated(hostId, result.bot)
    } catch (cause) {
      setError(describeBotError(cause, t('The bot could not be created.'), t))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      size="lg"
      title={t('New bot')}
      description={t('A global identity with its own workspace on a host. Project code stays in your existing worktrees.')}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={saving}
            disabled={!canSubmit}
          >
            {t('Create bot')}
          </Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label={t('Avatar')}>
          <BotAvatarPicker
            sprite={sprite}
            accent={accent}
            disabled={saving}
            onChange={(next) => {
              setSprite(next.sprite)
              setAccent(next.accent)
              setAvatarTouched(true)
            }}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('Name')} required>
            <Input
              size="small"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('e.g. Nova')}
              autoComplete="off"
              maxLength={80}
              disabled={saving}
            />
          </Field>
          <Field label={t('Role')}>
            <Input
              size="small"
              value={role}
              onChange={(event) => setRole(event.target.value)}
              placeholder={t('e.g. Chief of Staff')}
              autoComplete="off"
              maxLength={160}
              disabled={saving}
            />
          </Field>
          <Field
            label={t('Harness')}
            hint={harnessesLoading
              ? t('Loading agents…')
              : harnesses.length === 0 && harnessError === null
                ? t('No chat-capable agent is available on this host.')
                : undefined}
          >
            <Select
              size="small"
              value={harness}
              onChange={(event) => chooseHarness(event.target.value)}
              disabled={saving || harnessesLoading || harnesses.length === 0}
            >
              {harness === '' ? <option value="">{t('Choose an agent')}</option> : null}
              {harnesses.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </Select>
          </Field>
          <Field label={t('Run on')} required>
            <Select
              size="small"
              value={hostId}
              onChange={(event) => {
                setHostId(event.target.value)
                setPathTouched(false)
                setPathInput('')
                setBrowsing(false)
              }}
              disabled={saving || hosts.length === 0}
            >
              {hosts.length === 0 ? <option value="">{t('No host connected')}</option> : null}
              {hosts.map((host) => (
                <option key={host.id} value={host.id} disabled={!host.online}>
                  {hostOptionLabel(host, localHostId, t)}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('Workspace')}
            hint={t('Leave blank to use the default folder on this host.')}
            className="sm:col-span-2"
          >
            {browsing && selectedHost !== undefined ? (
              <FolderPicker
                hostId={selectedHost.id}
                hostName={selectedHost.name}
                initialPath={pathTouched ? pathInput.trim() : ''}
                onSelect={(path) => {
                  setPathTouched(true)
                  setPathInput(path)
                  setBrowsing(false)
                }}
                onCancel={() => setBrowsing(false)}
              />
            ) : (
              <div className="flex items-center gap-1.5">
                <Input
                  size="small"
                  value={pathValue}
                  onChange={(event) => {
                    setPathTouched(true)
                    setPathInput(event.target.value)
                  }}
                  placeholder={pathPlaceholder}
                  autoComplete="off"
                  disabled={saving}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setBrowsing(true)}
                  disabled={saving || selectedHost?.online !== true}
                >
                  {t('Browse…')}
                </Button>
              </div>
            )}
          </Field>
          <Field
            label={t('Instructions')}
            hint={instructionsSupported
              ? t('Applies to every chat this bot starts.')
              : undefined}
            className="sm:col-span-2"
          >
            <Textarea
              size="sm"
              rows={3}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder={t('What should this bot do? Keep it short.')}
              disabled={saving}
            />
          </Field>
        </div>
        <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
          {t('iCode manages the files inside this workspace. No project worktree is created.')}
          {' '}
          {t('You can change any of this later in Bot settings.')}
        </div>
        {harnessError !== null ? <Alert type="error" showIcon message={harnessError} /> : null}
        {!instructionsOk ? (
          <Alert
            type="warning"
            showIcon
            message={t('Choose an agent that supports instructions or clear the instructions field.')}
          />
        ) : null}
        {selectedHost !== undefined && !selectedHost.online ? (
          <Alert type="warning" showIcon message={t('This host is offline. Choose an online host to create a bot.')} />
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
