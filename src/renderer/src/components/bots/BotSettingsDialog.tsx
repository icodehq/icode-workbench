import { useEffect, useId, useRef, useState } from 'react'
import type { BotSummaryPayload } from '../../../../shared/schemas/bots'
import type { AssistantSettingsPayload } from '../../../../shared/schemas/assistant'
import type { GroupSummaryPayload } from '../../../../shared/schemas/groups'
import type { BotsWorkspaceState } from '../../state/use-bots'
import type { Notice } from '../../state/workspace'
import AssistantSettingsCard from '../AssistantSettingsCard'
import BotMemoryPane from './BotMemoryPane'
import BotSkillsPane from './BotSkillsPane'
import BotAutomationsPane from './BotAutomationsPane'
import AssistantAvatar from '../AssistantAvatar'
import { useT } from '../../i18n/use-i18n'
import Modal from '../ui/Modal'
import { Button } from '../ui/Button'
import { Form } from '../ui/Form'
import { Field } from '../ui/Field'
import { Input } from '../ui/Input'
import { Textarea } from '../ui/Textarea'
import { useConfirm } from '../ui/ConfirmProvider'

const COLORS = ['#6f7bf7', '#5b8def', '#4fb286', '#d9a441', '#c96f6f', '#9b6fd6']

export default function BotSettingsDialog({
  bot,
  state,
  groups,
  notify,
  onClose
}: {
  bot: BotSummaryPayload
  state: BotsWorkspaceState
  groups: GroupSummaryPayload[]
  notify: (notice: Notice) => void
  onClose: () => void
}): React.JSX.Element {
  const [tab, setTab] = useState<'identity' | 'agent' | 'access' | 'memory' | 'skills' | 'automations'>(
    'identity'
  )
  const [agentSettings, setAgentSettings] = useState<AssistantSettingsPayload | null>(null)
  const [name, setName] = useState(bot.name)
  const [role, setRole] = useState(bot.role)
  const [instructions, setInstructions] = useState(bot.instructions)
  const [color, setColor] = useState(bot.avatarColor)
  const [image, setImage] = useState<string | null>(bot.avatarImage)
  const [mascot, setMascot] = useState<string | null>(bot.avatarMascot)
  const [outfit, setOutfit] = useState<BotSummaryPayload['avatarOutfit']>(bot.avatarOutfit)
  const imageInput = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(bot.pausedAt !== null)
  const t = useT()
  const confirm = useConfirm()
  const identityFormId = useId()

  useEffect(() => {
    let cancelled = false
    void window.icode.bots.settings({ botId: bot.id }).then((result) => {
      if (!cancelled && result.ok) setAgentSettings(result.value)
    })
    return () => {
      cancelled = true
    }
  }, [bot.id])

  const saveAgentSettings = async (
    settings: AssistantSettingsPayload
  ): Promise<void> => {
    const updated = await state.updateBot({ botId: bot.id, settings })
    if (updated !== null && updated.settings !== null) {
      setAgentSettings(updated.settings)
    }
  }

  const togglePause = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const updated = await state.setPaused(bot.id, !paused)
    setBusy(false)
    if (updated !== null) setPaused(updated.pausedAt !== null)
  }

  const chooseImage = (file: File | undefined): void => {
    if (file === undefined) return
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      notify({ tone: 'error', message: t('bot.settings.avatarType') })
      return
    }
    if (file.size > 300_000) {
      notify({ tone: 'error', message: t('bot.settings.avatarTooLarge') })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') setImage(reader.result)
    }
    reader.onerror = () => notify({ tone: 'error', message: t('bot.settings.avatarRead') })
    reader.readAsDataURL(file)
  }

  const submit = async (): Promise<void> => {
    if (busy || name.trim().length === 0) return
    setBusy(true)
    const updated = await state.updateBot({
      botId: bot.id,
      name: name.trim(),
      role: role.trim() || bot.role,
      instructions: instructions.trim(),
      avatarColor: color,
      avatarImage: image,
      avatarMascot: mascot,
      avatarOutfit: outfit
    })
    setBusy(false)
    if (updated !== null) onClose()
  }

  const archive = async (): Promise<void> => {
    if (
      !(await confirm({
        title: t('bots.archive'),
        body: t('bots.archiveConfirm', { name: bot.name }),
        confirmLabel: t('bots.archive'),
        tone: 'warning'
      }))
    ) {
      return
    }
    if (await state.archiveBot(bot.id)) onClose()
  }

  return (
    <Modal
      label={t('bot.settings.title')}
      testId="bot-settings-dialog"
      size="2xl"
      onClose={onClose}
      closeOnBackdrop
      panelClassName="flex max-h-[86vh] flex-col p-0"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-3">
        <AssistantAvatar
          name={bot.name}
          status={bot.status}
          color={bot.avatarColor}
          image={image}
          mascot={mascot}
          outfit={outfit}
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{t('bot.settings.title')}</h2>
          <p className="truncate text-[10.5px] text-muted-foreground">
            {bot.role}
            {paused ? ` · ${t('bots.paused')}` : ''}
          </p>
        </div>
        <button
          type="button"
          className="inline-flex h-6 items-center rounded px-2 text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onClose}
          data-testid="bot-settings-close"
        >
          {t('common.close')}
        </button>
      </div>

      <div
        className="flex shrink-0 items-center gap-1 border-b border-border px-5 py-1.5"
        role="tablist"
        aria-label={t('bot.settings.title')}
        onKeyDown={(event) => {
          if (
            event.key !== 'ArrowLeft' &&
            event.key !== 'ArrowRight' &&
            event.key !== 'Home' &&
            event.key !== 'End'
          ) {
            return
          }
          const tabs = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')
          )
          if (tabs.length === 0) return
          const current = tabs.indexOf(document.activeElement as HTMLElement)
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) %
                  tabs.length
          event.preventDefault()
          tabs[next]?.click()
          tabs[next]?.focus()
        }}
      >
        {(
          [
            { id: 'identity' as const, label: t('bot.settings.identity') },
            { id: 'agent' as const, label: t('bot.settings.agent') },
            { id: 'access' as const, label: t('bot.settings.access') },
            { id: 'memory' as const, label: t('bot.settings.memory') },
            { id: 'skills' as const, label: t('bot.settings.skills') },
            { id: 'automations' as const, label: t('bot.settings.automations') }
          ]
        ).map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            aria-controls="bot-settings-panel"
            id={`bot-settings-tab-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            className={`inline-flex h-7 items-center rounded px-2.5 text-[11px] ${
              tab === entry.id
                ? 'bg-accent/15 text-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
            onClick={() => setTab(entry.id)}
            data-testid={`bot-settings-tab-${entry.id}`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto p-5"
        role="tabpanel"
        id="bot-settings-panel"
        aria-labelledby={`bot-settings-tab-${tab}`}
      >
        {tab === 'identity' ? (
          <Form
            id={identityFormId}
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <p className="text-[11px] text-muted-foreground">{t('bot.settings.body')}</p>
            <Field layout="stack" label={t('bot.settings.name')} className="mt-4">
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={40}
                showCount
                data-testid="bot-settings-name"
              />
            </Field>
            <Field layout="stack" label={t('bot.settings.role')} className="mt-3">
              <Input
                value={role}
                onChange={(event) => setRole(event.target.value)}
                maxLength={80}
                showCount
                data-testid="bot-settings-role"
              />
            </Field>
            <Field layout="stack" label={t('bot.settings.instructions')} className="mt-3">
              <Textarea
                className="h-32"
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                maxLength={4_000}
                placeholder={t('bot.settings.instructionsPlaceholder')}
                data-testid="bot-settings-instructions"
              />
            </Field>
            <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
              {t('bot.settings.avatar')}
            </span>
            <div className="mt-1 flex items-center gap-2">
              <AssistantAvatar
                name={name || bot.name}
                status={bot.status}
                color={color}
                image={image}
                mascot={mascot}
                outfit={outfit}
              />
              <button
                type="button"
                className="h-7 rounded border border-border px-2 text-[10.5px] hover:bg-muted"
                onClick={() => imageInput.current?.click()}
                data-testid="bot-settings-upload-avatar"
              >
                {t('bot.settings.uploadAvatar')}
              </button>
              {image !== null ? (
                <button
                  type="button"
                  className="h-7 rounded px-2 text-[10.5px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setImage(null)}
                  data-testid="bot-settings-remove-avatar"
                >
                  {t('bot.settings.removeAvatar')}
                </button>
              ) : null}
              <input
                ref={imageInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  chooseImage(event.target.files?.[0])
                  event.target.value = ''
                }}
                data-testid="bot-settings-avatar-input"
              />
            </div>
            <p className="mt-1 text-[9.5px] text-muted-foreground">
              {t('bot.settings.avatarHint')}
            </p>
            <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
              {t('bot.settings.mascot')}
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {['🦉','🤖','🐙','🦊','🐼','🦁','🐸','🐝'].map((glyph) => (
                <button
                  key={glyph}
                  type="button"
                  className={`h-7 w-7 rounded-full border text-[13px] ${
                    mascot === glyph ? 'border-foreground bg-muted' : 'border-transparent hover:bg-muted'
                  }`}
                  onClick={() => setMascot(mascot === glyph ? null : glyph)}
                  data-testid={`bot-settings-mascot-${glyph}`}
                >
                  {glyph}
                </button>
              ))}
            </div>
            <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
              {t('bot.settings.outfit')}
            </span>
            <div className="mt-1 flex items-center gap-1.5">
              {[
                ['none', '#9ca3af'],
                ['sun', '#f59e0b'],
                ['ocean', '#0ea5e9'],
                ['forest', '#10b981'],
                ['rose', '#f43f5e'],
                ['violet', '#8b5cf6']
              ].map(([id, hex]) => (
                <button
                  key={id}
                  type="button"
                  className={`h-5 w-5 rounded-full border-2 ${
                    (outfit ?? 'none') === id ? 'border-foreground' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: hex }}
                  onClick={() =>
                    setOutfit(
                      id === 'none'
                        ? null
                        : (id as NonNullable<BotSummaryPayload['avatarOutfit']>)
                    )
                  }
                  aria-label={id}
                  data-testid={`bot-settings-outfit-${id}`}
                />
              ))}
            </div>
            <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
              {t('bot.settings.color')}
            </span>
            <div className="mt-1 flex items-center gap-1.5">
              {COLORS.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={`h-5 w-5 rounded-full border-2 ${
                    color === entry ? 'border-foreground' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: entry }}
                  onClick={() => setColor(entry)}
                  aria-label={`Use ${entry}`}
                  data-testid={`bot-settings-color-${entry.slice(1)}`}
                />
              ))}
            </div>
          </Form>
        ) : tab === 'agent' ? (
          agentSettings === null ? (
            <p className="text-[11px] text-muted-foreground">{t('memory.loading')}</p>
          ) : (
            <AssistantSettingsCard
              settings={agentSettings}
              status={bot.status}
              harness={bot.harness}
              target={
                agentSettings.target.kind === 'wsl'
                  ? agentSettings.target.distro
                  : agentSettings.target.kind
              }
              onSave={saveAgentSettings}
            />
          )
        ) : tab === 'access' ? (
          <div className="space-y-4" data-testid="bot-access-pane">
            <div>
              <h3 className="text-[11px] font-semibold text-foreground">
                {t('bot.settings.whoCanAsk')}
              </h3>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                {groups.length === 0
                  ? t('bot.settings.accessOwnerOnly')
                  : t('bot.settings.accessGroupMembers')}
              </p>
              {groups.length > 0 ? (
                <ul className="mt-2 space-y-1">
                  {groups.map((group) => (
                    <li
                      key={group.id}
                      className="rounded-md border border-border bg-muted/20 px-2 py-1.5 text-[11px]"
                    >
                      {group.name}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div>
              <h3 className="text-[11px] font-semibold text-foreground">
                {t('bot.settings.accessTasks')}
              </h3>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                {t('bot.settings.accessTasksBody')}
              </p>
            </div>
            <div>
              <h3 className="text-[11px] font-semibold text-foreground">
                {t('bot.settings.accessTools')}
              </h3>
              <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                {t('bot.settings.accessToolsBody')}
              </p>
            </div>
          </div>
        ) : tab === 'memory' ? (
          <BotMemoryPane bot={bot} notify={notify} />
        ) : tab === 'skills' ? (
          <BotSkillsPane bot={bot} notify={notify} />
        ) : (
          <BotAutomationsPane bot={bot} notify={notify} />
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-5 py-3">
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void togglePause()}
            disabled={busy}
            data-testid="bot-settings-pause"
          >
            {paused ? t('bots.resume') : t('bots.pause')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="px-2 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void archive()}
            disabled={busy}
            data-testid="bot-settings-archive"
          >
            {t('bots.archive')}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            type={tab === 'identity' ? 'submit' : 'button'}
            form={tab === 'identity' ? identityFormId : undefined}
            onClick={tab === 'identity' ? undefined : () => void submit()}
            disabled={busy || name.trim().length === 0}
            data-testid="bot-settings-save"
          >
            {busy ? t('bot.settings.saving') : t('bot.settings.save')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
