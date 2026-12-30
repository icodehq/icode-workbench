import { useEffect, useState, type ReactNode } from 'react'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listProviders } from '@shared/client/api/providers'
import { listBotAudit, listBots, updateBot } from '@shared/client/api/bots'
import { ApiError } from '@shared/client/api/client'
import type { Bot, BotAuditEntry, BotManageBots, BotUpdateInput } from '@shared/client/types/bot'
import type { ChatPermissionMode, Session } from '@shared/client/types/session'
import type { Harness } from '@shared/client/types/harness'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import { BotAvatar, BotAvatarPicker } from '@shared/bot/BotAvatar'
import { legacyAvatarFor, resolveBotAvatar } from '@shared/bot/identity'
import type { AccentId, SpriteId } from '@shared/bot/identity'
import { findHomeChat } from '@shared/bot/bot-status'
import { homeHarnessMismatch } from '@shared/bot/bot-harness'
import { HarnessAvatar, harnessLabel } from '@shared/workbench/harness-avatar'
import { permissionModeLabel } from '@shared/session/chat/composer/permission-modes'
import { FolderPicker } from '@shared/workbench/actions/FolderPicker'
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '@shared/ui'
import {
  ALL_PERMISSION_MODES,
  defaultBotProviderId,
  defaultPermissionMode,
  describeBotError,
  joinWorkspacePath,
  modelOptionsFor,
  permissionModesFor,
  providerMatchesHarness,
  resetModelForHarness,
  supportsInstructions,
} from './bot/form'
import { BotHarnessMismatchNotice } from './bot/BotHarnessMismatchNotice'
import { useT } from './i18n'

export interface BotSettingsPageProps {
  host: Host
  bot: Bot
  chats: Session[]
  workspaceRoot: string | undefined
  localHostId: string | null
  onOpenChat: () => void
  onUpdated: (bot: Bot, session?: Session) => void
  onChatsChanged: (hostId: string, botId: string, chats: Session[]) => void
  onRequestDelete: () => void
}

const DEFAULT_MANAGE_BOTS: BotManageBots = { enabled: false, maxSubBots: 5, maxDepth: 1 }

function manageBotsFor(bot: Bot): BotManageBots {
  const value = bot.manageBots
  if (value === undefined) return DEFAULT_MANAGE_BOTS
  return {
    enabled: value.enabled === true,
    maxSubBots: Number.isFinite(value.maxSubBots) ? value.maxSubBots : DEFAULT_MANAGE_BOTS.maxSubBots,
    maxDepth: Number.isFinite(value.maxDepth) ? value.maxDepth : DEFAULT_MANAGE_BOTS.maxDepth,
  }
}

function auditTargetLabel(entry: BotAuditEntry, bots: readonly Bot[]): string {
  if (entry.targetBotId !== undefined && entry.targetBotId !== '') {
    return bots.find((candidate) => candidate.id === entry.targetBotId)?.name ?? entry.targetBotId
  }
  if (entry.targetGroupId !== undefined && entry.targetGroupId !== '') {
    return entry.targetGroupId
  }
  return entry.targetHostId !== '' ? entry.targetHostId : '—'
}

function auditActorLabel(entry: BotAuditEntry, bots: readonly Bot[]): string {
  return bots.find((candidate) => candidate.id === entry.actorBotId)?.name ?? entry.actorBotId
}

function auditTimeLabel(createdAt: string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(date)
}

function Card({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="rounded-[12px] border border-line bg-panel-raised/35 p-4">
      <div className="min-w-0">
        <h2 className="text-[13px] font-semibold tracking-[-0.005em] text-ink">{title}</h2>
        {description !== undefined ? (
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{description}</p>
        ) : null}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  )
}

function lifecycleMeta(
  home: Session | undefined,
  t: (key: string) => string,
): { title: string; meta: string; dot: string } {
  if (home === undefined) {
    return {
      title: t('Stopped'),
      meta: t('No live chat process · Open chat to start'),
      dot: 'bg-line-strong',
    }
  }
  if (home.state === 'live' || home.state === 'starting') {
    if (home.state === 'starting') {
      return { title: t('Active'), meta: t('Starting in Chat'), dot: 'bg-blue' }
    }
    if (home.activity?.state === 'waiting') {
      return {
        title: t('Active'),
        meta: t('Responding in Chat · waiting on your input'),
        dot: 'bg-warning',
      }
    }
    if (home.activity?.state === 'working') {
      return { title: t('Active'), meta: t('Working in Chat'), dot: 'bg-blue' }
    }
    return {
      title: t('Active'),
      meta: t('Idle in Chat · ready for a message'),
      dot: 'bg-success',
    }
  }
  return {
    title: t('Stopped'),
    meta: t('No live chat process · Resume from Chat'),
    dot: 'bg-line-strong',
  }
}

export function BotSettingsPage({
  host,
  bot,
  chats,
  workspaceRoot,
  localHostId,
  onOpenChat,
  onUpdated,
  onChatsChanged,
  onRequestDelete,
}: BotSettingsPageProps) {
  const t = useT()
  const [baseline, setBaseline] = useState(bot)
  const [name, setName] = useState(bot.name)
  const [role, setRole] = useState(bot.role)
  const initialAvatar = resolveBotAvatar({
    id: bot.id, name: bot.name, role: bot.role,
    sprite: bot.avatarSprite, accent: bot.avatarAccent,
    shape: bot.avatarShape, color: bot.avatarColor,
  })
  const [sprite, setSprite] = useState<SpriteId>(initialAvatar.sprite)
  const [accent, setAccent] = useState<AccentId>(initialAvatar.accent)
  const [harness, setHarness] = useState(bot.harness)
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>(bot.permissionMode)
  const [model, setModel] = useState(bot.model)
  const [instructions, setInstructions] = useState(bot.instructions)
  const [workspacePath, setWorkspacePath] = useState(bot.workspacePath)
  const [browsing, setBrowsing] = useState(false)
  const [providerId, setProviderId] = useState(bot.providerId)
  const [coordinatorApprovals, setCoordinatorApprovals] = useState(bot.coordinatorApprovals === true)
  const initialManageBots = manageBotsFor(bot)
  const [manageBotsEnabled, setManageBotsEnabled] = useState(initialManageBots.enabled)
  const [maxSubBots, setMaxSubBots] = useState(String(initialManageBots.maxSubBots))
  const [maxDepth, setMaxDepth] = useState(String(initialManageBots.maxDepth))
  const [hostBots, setHostBots] = useState<Bot[]>([])
  const [auditEntries, setAuditEntries] = useState<BotAuditEntry[]>([])
  const [auditLoaded, setAuditLoaded] = useState(false)
  const [auditError, setAuditError] = useState<string | null>(null)
  const [harnesses, setHarnesses] = useState<Harness[]>([])
  const [providers, setProviders] = useState<Provider[]>([])
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [metaError, setMetaError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false)
  const [pendingInput, setPendingInput] = useState<BotUpdateInput | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setMetaError(null)
    setProvidersLoaded(false)
    Promise.all([listHarnesses(host.id), listProviders()])
      .then(([harnessResult, providerResult]) => {
        if (cancelled) return
        setHarnesses(harnessResult.harnesses)
        setProviders(providerResult.providers)
        setProvidersLoaded(true)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setMetaError(describeBotError(cause, t('Unable to load agents and providers.'), t))
      })
    return () => { cancelled = true }
  }, [host.id, t])

  useEffect(() => {
    let cancelled = false
    if (typeof listBots !== 'function') return
    listBots(host.id)
      .then((result) => {
        if (!cancelled) setHostBots(result?.bots ?? [])
      })
      .catch(() => {
        if (!cancelled) setHostBots([])
      })
    return () => { cancelled = true }
  }, [host.id])

  useEffect(() => {
    let cancelled = false
    setAuditLoaded(false)
    setAuditError(null)
    if (typeof listBotAudit !== 'function') {
      setAuditEntries([])
      setAuditLoaded(true)
      return
    }
    listBotAudit(host.id, bot.id)
      .then((result) => {
        if (cancelled) return
        setAuditEntries(Array.isArray(result?.entries) ? result.entries : [])
        setAuditLoaded(true)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setAuditEntries([])
        setAuditError(describeBotError(cause, t('Recent operations could not be loaded.'), t))
        setAuditLoaded(true)
      })
    return () => { cancelled = true }
  }, [host.id, bot.id, t])

  const selectedHarness = harnesses.find((entry) => entry.id === harness)
  const selectableHarnesses = harnesses.filter((entry) => (
    entry.capabilities.chat === true
    && (entry.status === 'available' || entry.id === bot.harness)
  ))
  const permissionChoices = selectedHarness === undefined
    ? ALL_PERMISSION_MODES
    : permissionModesFor(selectedHarness)
  const models = modelOptionsFor(providers, harness, model)
  const instructionsSupported = selectedHarness === undefined || supportsInstructions(selectedHarness)
  const instructionsOk = instructions.trim() === '' || instructionsSupported
  const workspaceEditable = chats.length === 0
  const nameValid = name.trim() !== '' && name.trim().length <= 80
  const home = findHomeChat(chats)
  const lifecycle = lifecycleMeta(home, t)
  const homeAgent = home !== undefined ? harnessLabel(home.harness) : null
  const mismatch = homeHarnessMismatch(baseline.harness, home)
  const matchingProviders = providers.filter((entry) => entry.harness === harness)
  const providerOk = !providersLoaded || providerMatchesHarness(providers, harness, providerId)
  const selectedProvider = providers.find((entry) => entry.id === providerId)
  const providerDisplay = selectedProvider?.name ?? providerId
  const harnessChanged = harness !== baseline.harness
  const chatHarnessHint = harnessChanged
    ? chats.length > 0
      ? home !== undefined
        ? t('The current chat uses {currentAgent}. Saving will stop and archive it and start a new chat with {newAgent}. Existing group chat seats keep their current agent.', {
            currentAgent: harnessLabel(home.harness), newAgent: harnessLabel(harness),
          })
        : t('Saving will stop and archive the current bot chats and start a new chat with {newAgent}. Existing group chat seats keep their current agent.', {
            newAgent: harnessLabel(harness),
          })
      : t('New chats will use {newAgent}.', { newAgent: harnessLabel(harness) })
    : null
  const pendingHarness = pendingInput?.harness ?? harness
  const pendingAgent = harnessLabel(pendingHarness)
  const baselineManageBots = manageBotsFor(baseline)
  const parsedMaxSubBots = Number(maxSubBots)
  const parsedMaxDepth = Number(maxDepth)
  const maxSubBotsValid = maxSubBots.trim() !== ''
    && Number.isInteger(parsedMaxSubBots) && parsedMaxSubBots >= 0 && parsedMaxSubBots <= 20
  const maxDepthValid = maxDepth.trim() !== ''
    && Number.isInteger(parsedMaxDepth) && parsedMaxDepth >= 0 && parsedMaxDepth <= 1
  const manageBotsValid = maxSubBotsValid && maxDepthValid
  const creatorName = baseline.createdBy !== undefined
    ? hostBots.find((candidate) => candidate.id === baseline.createdBy?.botId)?.name ?? baseline.createdBy.botId
    : null
  const recentAudit = [...auditEntries].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt)
    const rightTime = Date.parse(right.createdAt)
    if (Number.isNaN(leftTime) || Number.isNaN(rightTime)) return 0
    return rightTime - leftTime
  })

  const baselineAvatar = resolveBotAvatar({
    id: baseline.id, name: baseline.name, role: baseline.role,
    sprite: baseline.avatarSprite, accent: baseline.avatarAccent,
    shape: baseline.avatarShape, color: baseline.avatarColor,
  })
  const dirty = name !== baseline.name
    || role !== baseline.role
    || sprite !== baselineAvatar.sprite
    || accent !== baselineAvatar.accent
    || harness !== baseline.harness
    || permissionMode !== baseline.permissionMode
    || model !== baseline.model
    || instructions !== baseline.instructions
    || (workspaceEditable && workspacePath !== baseline.workspacePath)
    || providerId !== baseline.providerId
    || coordinatorApprovals !== (baseline.coordinatorApprovals === true)
    || manageBotsEnabled !== baselineManageBots.enabled
    || maxSubBots !== String(baselineManageBots.maxSubBots)
    || maxDepth !== String(baselineManageBots.maxDepth)
  const canSave = dirty && !saving && nameValid && instructionsOk && providerOk && manageBotsValid

  function chooseHarness(next: string): void {
    setHarness(next)
    setNotice(null)
    setError(null)
    const entry = harnesses.find((item) => item.id === next)
    if (entry !== undefined) {
      const modes = permissionModesFor(entry)
      if (!modes.includes(permissionMode)) setPermissionMode(defaultPermissionMode(entry))
    }
    setProviderId(defaultBotProviderId(providers, next))
    setModel((current) => resetModelForHarness(providers, next, current))
  }

  function applyBot(next: Bot): void {
    setBaseline(next)
    setName(next.name)
    setRole(next.role)
    const nextAvatar = resolveBotAvatar({
      id: next.id, name: next.name, role: next.role,
      sprite: next.avatarSprite, accent: next.avatarAccent,
      shape: next.avatarShape, color: next.avatarColor,
    })
    setSprite(nextAvatar.sprite)
    setAccent(nextAvatar.accent)
    setHarness(next.harness)
    setPermissionMode(next.permissionMode)
    setModel(next.model)
    setInstructions(next.instructions)
    setWorkspacePath(next.workspacePath)
    setBrowsing(false)
    setProviderId(next.providerId)
    setCoordinatorApprovals(next.coordinatorApprovals === true)
    const nextManage = manageBotsFor(next)
    setManageBotsEnabled(nextManage.enabled)
    setMaxSubBots(String(nextManage.maxSubBots))
    setMaxDepth(String(nextManage.maxDepth))
  }

  function buildUpdateInput(): BotUpdateInput {
    const legacyAvatar = legacyAvatarFor(sprite, accent)
    return {
      name: name.trim(),
      role: role.trim(),
      avatarSprite: sprite,
      avatarAccent: accent,
      avatarShape: legacyAvatar.shape,
      avatarColor: legacyAvatar.color,
      harness,
      permissionMode,
      model: model.trim(),
      instructions,
      ...(providerId !== baseline.providerId ? { providerId } : {}),
      ...(workspaceEditable ? { workspacePath: workspacePath.trim() } : {}),
      coordinatorApprovals,
      manageBots: {
        enabled: manageBotsEnabled,
        maxSubBots: parsedMaxSubBots,
        maxDepth: parsedMaxDepth,
      },
    }
  }

  async function submitSave(input: BotUpdateInput, confirmed: boolean): Promise<void> {
    setSaving(true)
    setError(null)
    setNotice(null)
    if (confirmed) setSwitchError(null)
    try {
      const result = await updateBot(
        host.id, bot.id,
        confirmed ? { ...input, confirmHarnessSwitch: true } : input,
      )
      applyBot(result.bot)
      if (result.session !== undefined) {
        onChatsChanged(host.id, bot.id, [result.session])
      }
      setConfirmSwitchOpen(false)
      setPendingInput(null)
      setSwitchError(null)
      setNotice(result.session !== undefined
        ? t('Saved. A new chat was started with {agent}.', { agent: harnessLabel(result.bot.harness) })
        : t('Saved.'))
      onUpdated(result.bot, result.session)
    } catch (cause) {
      const message = describeBotError(cause, t('The bot could not be saved.'), t)
      if (confirmed) {
        setSwitchError(message)
      } else if (cause instanceof ApiError && cause.code === 'bot_harness_switch_required') {
        setPendingInput(input)
        setSwitchError(null)
        setConfirmSwitchOpen(true)
      } else {
        setError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  function save(): void {
    if (!canSave) return
    const input = buildUpdateInput()
    if (harnessChanged && chats.length > 0) {
      setPendingInput(input)
      setSwitchError(null)
      setConfirmSwitchOpen(true)
      return
    }
    void submitSave(input, false)
  }

  function cancelSwitch(): void {
    if (saving) return
    setConfirmSwitchOpen(false)
    setPendingInput(null)
    setSwitchError(null)
  }

  const workspaceHint = workspaceEditable
    ? workspaceRoot !== undefined && workspaceRoot !== ''
      ? t('Leave blank to use {path}.', { path: joinWorkspacePath(workspaceRoot, bot.id) })
      : t('Leave blank to use the default folder on this host.')
    : t('The workspace path is fixed once this bot has chats.')

  const hostLabel = `${host.name}${host.id === localHostId ? ` · ${t('Local')}` : ''}${!host.online ? ` · ${t('Offline')}` : ''}`

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel" aria-label={t('Bot settings')}>
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-5">
        <BotAvatar
          sprite={sprite}
          accent={accent}
          shape={bot.avatarShape}
          color={bot.avatarColor}
          name={name}
          role={role}
          seed={bot.id}
          variant="full"
          className="h-11 w-11 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <h1 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">{t('Bot settings')}</h1>
          <p className="truncate text-[11px] text-muted">
            {bot.role.trim() !== ''
              ? `${bot.name} · ${bot.role} · ${t('global identity and private workspace')}`
              : `${bot.name} · ${t('global identity and private workspace')}`}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onOpenChat} disabled={saving}>
          {t('Back to chat')}
        </Button>
        <Button size="sm" variant="primary" loading={saving} disabled={!canSave} onClick={() => void save()}>
          {t('Save changes')}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1100px] px-6 py-6">
          {error !== null ? (
            <div className="mb-4">
              <Alert type="error" showIcon message={error} closable onClose={() => setError(null)} />
            </div>
          ) : null}
          {notice !== null ? (
            <div className="mb-4">
              <Alert type="info" showIcon message={notice} closable onClose={() => setNotice(null)} />
            </div>
          ) : null}
          {metaError !== null ? (
            <div className="mb-4">
              <Alert type="warning" showIcon message={metaError} />
            </div>
          ) : null}
          {mismatch !== null && home !== undefined ? (
            <div className="mb-4">
              <BotHarnessMismatchNotice
                hostId={host.id}
                bot={baseline}
                chat={home}
                onRepaired={(session) => {
                  onChatsChanged(host.id, bot.id, [session])
                  setNotice(t('A new chat was started with {agent}.', { agent: harnessLabel(session.harness) }))
                }}
              />
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
            <div className="flex min-w-0 flex-col gap-4">
              <Card
                title={t('Identity')}
                description={t('How {name} appears across iCode and which agent runs it.', { name: bot.name })}
              >
                <div className="space-y-3">
                  <Field label={t('Avatar')}>
                    <BotAvatarPicker
                      compact
                      sprite={sprite}
                      accent={accent}
                      disabled={saving}
                      onChange={(next) => {
                        setSprite(next.sprite)
                        setAccent(next.accent)
                      }}
                    />
                  </Field>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label={t('Name')} required>
                      <Input
                        size="small"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        maxLength={80}
                        disabled={saving}
                      />
                    </Field>
                    <Field label={t('Role')}>
                      <Input
                        size="small"
                        value={role}
                        onChange={(event) => setRole(event.target.value)}
                        maxLength={160}
                        disabled={saving}
                      />
                    </Field>
                    <Field label={t('Harness')}>
                      <Select
                        size="small"
                        value={harness}
                        onChange={(event) => chooseHarness(event.target.value)}
                        disabled={saving || selectableHarnesses.length === 0}
                      >
                        {!selectableHarnesses.some((entry) => entry.id === harness) ? (
                          <option value={harness}>{selectedHarness?.label ?? harness}</option>
                        ) : null}
                        {selectableHarnesses.map((entry) => (
                          <option key={entry.id} value={entry.id}>{entry.label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label={t('Permission mode')} hint={t('Changes apply immediately to the active chat.')}>
                      <Select
                        size="small"
                        value={permissionMode}
                        onChange={(event) => setPermissionMode(event.target.value as ChatPermissionMode)}
                        disabled={saving}
                      >
                        {!permissionChoices.includes(permissionMode) ? (
                          <option value={permissionMode}>{permissionModeLabel(permissionMode, t)}</option>
                        ) : null}
                        {permissionChoices.map((mode) => (
                          <option key={mode} value={mode}>{permissionModeLabel(mode, t)}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field
                      label={t('Run on')}
                      hint={t('Bots run on the host that owns their workspace.')}
                    >
                      <div
                        className="flex h-9 w-full items-center gap-2 rounded-md border border-line bg-panel-raised/50 px-2.5 text-[12px] text-muted"
                        title={hostLabel}
                      >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${host.online ? 'bg-success' : 'bg-line-strong'}`} aria-hidden="true" />
                        <span className="min-w-0 truncate">{hostLabel}</span>
                      </div>
                    </Field>
                    <Field label={t('Model')} hint={t('Harness default follows the selected agent and provider. Changes apply to new chats.')}>
                      <Select
                        size="small"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        disabled={saving}
                      >
                        <option value="">{t('Harness default')}</option>
                        {models.map((entry) => (
                          <option key={entry} value={entry}>{entry}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field
                      label={t('Provider')}
                      hint={providerOk
                        ? t('Uses the machine’s own CLI configuration when empty. Changes apply to new chats.')
                        : t('The current provider does not match {agent}. Choose Machine default or a matching provider.', { agent: harnessLabel(harness) })}
                    >
                      <Select
                        size="small"
                        value={providerId}
                        onChange={(event) => {
                          setProviderId(event.target.value)
                          setNotice(null)
                          setError(null)
                        }}
                        disabled={saving || !providersLoaded}
                      >
                        <option value="">{t('Machine default')}</option>
                        {matchingProviders.map((entry) => (
                          <option key={entry.id} value={entry.id}>{entry.name}</option>
                        ))}
                        {!providerOk ? (
                          <option value={providerId}>{providerDisplay}</option>
                        ) : null}
                      </Select>
                    </Field>
                  </div>
                  {creatorName !== null ? (
                    <div
                      className="mt-3 flex items-center gap-1.5 rounded-md border border-line bg-canvas px-3 py-2 text-[11px] text-muted"
                      data-bot-lineage={baseline.createdBy?.botId ?? ''}
                    >
                      {t('Created by {name}', { name: creatorName })}
                    </div>
                  ) : null}
                  {chatHarnessHint !== null ? (
                    <div className="mt-3">
                      <Alert type="info" showIcon message={chatHarnessHint} />
                    </div>
                  ) : null}
                </div>
              </Card>

              <Card
                title={t('Instructions')}
                description={t('Applies to every chat this bot starts. Changes apply to new chats.')}
              >
                <Field
                  label={t('Operating instructions')}
                  hint={instructionsSupported
                    ? undefined
                    : t('This agent does not support custom instructions.')}
                >
                  <Textarea
                    size="sm"
                    rows={5}
                    className="min-h-[112px]"
                    value={instructions}
                    onChange={(event) => setInstructions(event.target.value)}
                    disabled={saving}
                  />
                </Field>
                {!instructionsOk ? (
                  <div className="mt-3">
                    <Alert
                      type="warning"
                      showIcon
                      message={t('Choose an agent that supports instructions or clear the instructions field.')}
                    />
                  </div>
                ) : null}
              </Card>

              <Card
                title={t('Bot management')}
                description={t('Only supervisor bots with this permission can manage bots and rooms. Recruited bots do not inherit it. Sensitive actions such as deleting bots or changing permissions need owner approval in a later stage.')}
              >
                <div className="space-y-3">
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-checked={manageBotsEnabled}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-ink"
                      checked={manageBotsEnabled}
                      disabled={saving}
                      onChange={(event) => {
                        setManageBotsEnabled(event.target.checked)
                        setNotice(null)
                        setError(null)
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-medium text-ink">{t('Can manage bots')}</span>
                      <span className="mt-0.5 block text-[10.5px] leading-snug text-muted">
                        {t('Allow {name} to recruit bots, create rooms, and coordinate them.', { name: bot.name })}
                      </span>
                    </span>
                  </label>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field
                      label={t('Max sub-bots')}
                      hint={t('Maximum number of bots this supervisor can create (0–20).')}
                    >
                      <Input
                        size="small"
                        type="number"
                        min={0}
                        max={20}
                        step={1}
                        value={maxSubBots}
                        aria-label={t('Max sub-bots')}
                        status={maxSubBotsValid ? undefined : 'error'}
                        onChange={(event) => {
                          setMaxSubBots(event.target.value)
                          setNotice(null)
                          setError(null)
                        }}
                        disabled={saving}
                      />
                    </Field>
                    <Field
                      label={t('Max depth')}
                      hint={t('How many levels of supervisors can recruit (0–1).')}
                    >
                      <Input
                        size="small"
                        type="number"
                        min={0}
                        max={1}
                        step={1}
                        value={maxDepth}
                        aria-label={t('Max depth')}
                        status={maxDepthValid ? undefined : 'error'}
                        onChange={(event) => {
                          setMaxDepth(event.target.value)
                          setNotice(null)
                          setError(null)
                        }}
                        disabled={saving}
                      />
                    </Field>
                  </div>
                  {!manageBotsValid ? (
                    <Alert
                      type="warning"
                      showIcon
                      message={t('Use a whole number from 0–20 for Max sub-bots and 0–1 for Max depth.')}
                    />
                  ) : null}
                </div>
              </Card>
            </div>

            <div className="flex min-w-0 flex-col gap-4">
              <Card
                title={t('Workspace')}
                description={t('Where {name} keeps its private files. iCode manages the contents; project work stays in repo worktrees.', { name: bot.name })}
              >
                <Field label={t('Folder path')} hint={workspaceHint}>
                  {browsing && workspaceEditable ? (
                    <FolderPicker
                      hostId={host.id}
                      hostName={host.name}
                      initialPath={workspacePath.trim()}
                      onSelect={(path) => {
                        setWorkspacePath(path)
                        setBrowsing(false)
                        setNotice(null)
                        setError(null)
                      }}
                      onCancel={() => setBrowsing(false)}
                    />
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <Input
                        size="small"
                        value={workspacePath}
                        onChange={(event) => setWorkspacePath(event.target.value)}
                        autoComplete="off"
                        disabled={saving || !workspaceEditable}
                      />
                      {workspaceEditable ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setBrowsing(true)}
                          disabled={saving || !host.online}
                        >
                          {t('Browse…')}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </Field>
              </Card>

              <Card
                title={t('Worker approvals')}
                description={t('Controls whether {name} can answer a worker permission request. Worker questions are always routed to {name} first; only you can allow for the whole session.', { name: bot.name })}
              >
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-canvas px-3 py-2.5">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-ink"
                    checked={coordinatorApprovals}
                    disabled={saving}
                    onChange={(event) => {
                      setCoordinatorApprovals(event.target.checked)
                      setNotice(null)
                      setError(null)
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block text-[12px] font-medium text-ink">{t('Coordinator approvals')}</span>
                    <span className="mt-0.5 block text-[10.5px] leading-snug text-muted">
                      {coordinatorApprovals
                        ? t('{name} may allow a single worker action with a reason. Allow for session and person-only prompts still require you.', { name: bot.name })
                        : t('{name} can deny a risky worker permission request with a reason, but only you can allow it.', { name: bot.name })}
                    </span>
                  </span>
                </label>
              </Card>

              <Card
                title={t('Recent operations')}
                description={t('Bot management actions by supervisors, newest first.')}
              >
                {auditError !== null ? (
                  <Alert type="warning" showIcon message={auditError} />
                ) : !auditLoaded ? (
                  <p className="text-[11.5px] text-muted">{t('Loading…')}</p>
                ) : recentAudit.length === 0 ? (
                  <p className="text-[11.5px] text-muted" data-bot-audit-empty="">{t('No operations yet')}</p>
                ) : (
                  <ul className="space-y-1.5" data-bot-audit-list="">
                    {recentAudit.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-wrap items-baseline gap-x-1.5 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] leading-snug"
                        data-bot-audit-entry={entry.action}
                      >
                        <span className="text-muted">{auditTimeLabel(entry.createdAt)}</span>
                        <span className="text-muted">·</span>
                        <span className="font-medium text-ink">{auditActorLabel(entry, hostBots)}</span>
                        <span className="text-muted">·</span>
                        <span className="font-mono text-[10.5px] text-muted">{entry.action}</span>
                        <span className="text-muted">·</span>
                        <span className="min-w-0 truncate text-ink">{auditTargetLabel(entry, hostBots)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card
                title={t('Lifecycle')}
                description={t('Remove this bot and its workspace from this host.')}
              >
                <div className="flex items-center gap-2.5 rounded-lg border border-line bg-canvas px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium text-ink">{lifecycle.title}</div>
                    <div className="mt-0.5 text-[10.5px] leading-snug text-muted">{lifecycle.meta}</div>
                    {home !== undefined ? (
                      <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-muted">
                        <HarnessAvatar harness={home.harness} size={14} />
                        <span>{t('Current chat agent: {agent}', { agent: homeAgent ?? home.harness })}</span>
                      </div>
                    ) : null}
                  </div>
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${lifecycle.dot}`} aria-hidden="true" />
                </div>
                <div className="mt-3">
                  <Button size="sm" variant="ghost" tone="danger" onClick={onRequestDelete} disabled={saving}>
                    {t('Delete bot…')}
                  </Button>
                </div>
              </Card>
            </div>
          </div>
        </div>
      </div>
      <Dialog
        open={confirmSwitchOpen}
        title={t('Switch agent to {agent}?', { agent: pendingAgent })}
        onClose={cancelSwitch}
        footer={(
          <>
            <Button variant="ghost" disabled={saving} onClick={cancelSwitch}>{t('Cancel')}</Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={() => { if (pendingInput !== null) void submitSave(pendingInput, true) }}
            >
              {t('Switch and start new chat')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('Switching to {newAgent} stops and archives the current chat and starts a new chat with {newAgent}. The new chat does not inherit the old conversation context.', { newAgent: pendingAgent })}
          </p>
          <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {t('Archived chats keep their transcripts but are hidden from this bot. Existing group chat seats keep their current agent.')}
          </div>
          {switchError !== null ? <Alert type="error" showIcon message={switchError} /> : null}
        </div>
      </Dialog>
    </section>
  )
}
