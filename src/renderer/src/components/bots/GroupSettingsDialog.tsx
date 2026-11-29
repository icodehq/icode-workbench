import { useEffect, useId, useState } from 'react'
import type { BotSummaryPayload } from '../../../../shared/schemas/bots'
import type { GroupReplyMode } from '../../../../shared/domain/group'
import type { GroupSummaryPayload, GroupUpdateInput } from '../../../../shared/schemas/groups'
import AssistantAvatar from '../AssistantAvatar'
import { useT } from '../../i18n/use-i18n'
import Modal from '../ui/Modal'
import { Form } from '../ui/Form'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Input } from '../ui/Input'
import { Select } from '../ui/Select'
import { useConfirm } from '../ui/ConfirmProvider'

/** Rename a group and change its members or default replier. */
export default function GroupSettingsDialog({
  group,
  bots,
  onUpdateGroup,
  onArchive,
  onDelete,
  onClose
}: {
  group: GroupSummaryPayload
  bots: BotSummaryPayload[]
  onUpdateGroup: (input: GroupUpdateInput) => Promise<GroupSummaryPayload | null>
  onArchive: () => Promise<boolean>
  onDelete: () => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const formId = useId()
  const confirm = useConfirm()
  const [name, setName] = useState(group.name)
  const [selected, setSelected] = useState<string[]>(group.memberBotIds)
  const [defaultBotId, setDefaultBotId] = useState(
    group.defaultBotId ?? group.memberBotIds[0] ?? ''
  )
  const [mode, setMode] = useState<GroupReplyMode['kind']>(group.replyMode.kind)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (selected.includes(defaultBotId)) return
    setDefaultBotId(selected[0] ?? '')
  }, [defaultBotId, selected])

  const canSave = name.trim().length > 0 && selected.length > 0 && !busy
  const save = async (): Promise<void> => {
    if (!canSave) return
    setBusy(true)
    const replier = selected.includes(defaultBotId) ? defaultBotId : (selected[0] ?? '')
    const updated = await onUpdateGroup({
      groupId: group.id,
      revision: group.revision,
      name: name.trim(),
      memberBotIds: selected,
      defaultBotId: replier.length === 0 ? null : replier,
      replyMode:
        mode === 'bot' && replier.length > 0
          ? { kind: 'bot', botId: replier }
          : mode === 'all'
            ? { kind: 'all' }
            : { kind: 'mentions' }
    })
    setBusy(false)
    if (updated !== null) onClose()
  }

  const archive = async (): Promise<void> => {
    if (
      !(await confirm({
        title: t('bots.archiveGroup'),
        body: t('bots.archiveGroupConfirm', { name: group.name }),
        confirmLabel: t('bots.archiveGroup'),
        tone: 'warning'
      }))
    ) {
      return
    }
    if (await onArchive()) onClose()
  }

  const remove = async (): Promise<void> => {
    if (
      !(await confirm({
        title: t('bots.deleteGroup'),
        body: t('bots.deleteGroupConfirm', { name: group.name }),
        confirmLabel: t('bots.deleteGroup'),
        tone: 'danger'
      }))
    ) {
      return
    }
    if (await onDelete()) onClose()
  }

  return (
    <Modal
      label={t('bots.groupSettings.title')}
      testId="group-settings-dialog"
      onClose={onClose}
      closeOnBackdrop
      panelClassName="p-5"
      title={t('bots.groupSettings.title')}
      closable={false}
      footerClassName="mt-5 items-center justify-between"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="px-2 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void archive()}
            disabled={busy}
            data-testid="group-settings-archive"
          >
            {t('bots.archiveGroup')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="px-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void remove()}
            disabled={busy}
            data-testid="group-settings-delete"
          >
            {t('bots.deleteGroup')}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              busy={busy}
              type="submit"
              form={formId}
              disabled={!canSave}
              data-testid="group-settings-save"
            >
              {t('bot.settings.save')}
            </Button>
          </div>
        </>
      }
    >
      <Form id={formId} onSubmit={(event) => { event.preventDefault(); void save() }}>
        <Field layout="stack" label={t('bots.newGroup.name')} className="mt-4">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            autoFocus
            data-testid="group-settings-name"
          />
        </Field>
        <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
          {t('bots.newGroup.members')}
        </span>
        <div className="mt-1 max-h-44 space-y-0.5 overflow-y-auto rounded border border-border bg-background p-1">
          {bots.map((bot) => {
            const checked = selected.includes(bot.id)
            return (
              <label
                key={bot.id}
                className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    setSelected((current) =>
                      checked ? current.filter((id) => id !== bot.id) : [...current, bot.id]
                    )
                  }
                  data-testid={`group-settings-member-${bot.id}`}
                />
                <AssistantAvatar
                  name={bot.name}
                  status={bot.status}
                  size="sm"
                  color={bot.avatarColor}
                  image={bot.avatarImage}
            mascot={bot.avatarMascot}
            outfit={bot.avatarOutfit}
                />
                <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                <span className="truncate text-[10px] text-muted-foreground">
                  {bot.pausedAt !== null ? t('bots.paused') : bot.role}
                </span>
              </label>
            )
          })}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Field layout="stack" label={t('bots.newGroup.defaultBot')}>
            <Select
              value={defaultBotId}
              onChange={(event) => setDefaultBotId(event.target.value)}
              data-testid="group-settings-default-bot"
            >
              {bots
                .filter((bot) => selected.includes(bot.id))
                .map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field layout="stack" label={t('bots.reply.label')}>
            <Select
              value={mode}
              onChange={(event) => setMode(event.target.value as GroupReplyMode['kind'])}
              data-testid="group-settings-reply-mode"
            >
              <option value="bot">{t('bots.reply.botShort')}</option>
              <option value="all">{t('bots.reply.all')}</option>
              <option value="mentions">{t('bots.reply.mentions')}</option>
            </Select>
          </Field>
        </div>
      </Form>
    </Modal>
  )
}
