import { useEffect, useId, useState } from 'react'
import { Plus } from 'lucide-react'
import type { GroupReplyMode } from '../../../../shared/domain/group'
import type { GroupSummaryPayload } from '../../../../shared/schemas/groups'
import type { BotsWorkspaceState } from '../../state/use-bots'
import AssistantAvatar from '../AssistantAvatar'
import { useT } from '../../i18n/use-i18n'
import Modal from '../ui/Modal'
import { Form } from '../ui/Form'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Input } from '../ui/Input'
import { Select } from '../ui/Select'
import { Textarea } from '../ui/Textarea'

export function NewGroupDialog({
  state,
  onCreated,
  onClose
}: {
  state: BotsWorkspaceState
  onCreated?: (group: GroupSummaryPayload) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const formId = useId()
  const bots = state.bots
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<string[]>(() => bots.map((bot) => bot.id))
  const [defaultBotId, setDefaultBotId] = useState<string>(bots[0]?.id ?? '')
  const [mode, setMode] = useState<GroupReplyMode['kind']>('bot')
  const [opening, setOpening] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (defaultBotId.length > 0 && selected.includes(defaultBotId)) return
    setDefaultBotId(selected[0] ?? '')
  }, [defaultBotId, selected])

  const canCreate = name.trim().length > 0 && selected.length > 0 && !busy
  const create = async (): Promise<void> => {
    if (!canCreate) return
    setBusy(true)
    const replier = selected.includes(defaultBotId) ? defaultBotId : (selected[0] ?? '')
    const group = await state.createGroup({
      name: name.trim(),
      memberBotIds: selected,
      ...(replier.length > 0 ? { defaultBotId: replier } : {}),
      replyMode:
        mode === 'bot' && replier.length > 0
          ? { kind: 'bot', botId: replier }
          : mode === 'all'
            ? { kind: 'all' }
            : { kind: 'mentions' }
    })
    if (group !== null) {
      const openingText = opening.trim()
      if (openingText.length > 0) {
        const thread = group.threads.find((entry) => entry.isDefault) ?? group.threads[0]
        if (thread !== undefined) {
          await window.icode.groups.send({
            groupId: group.id,
            threadId: thread.id,
            text: openingText
          })
        }
      }
      setBusy(false)
      onCreated?.(group)
      onClose()
      return
    }
    setBusy(false)
  }

  return (
    <Modal
      label={t('bots.newGroup.title')}
      onClose={onClose}
      closeOnBackdrop
      panelClassName="p-5"
      title={t('bots.newGroup.title')}
      subtitle={t('bots.newGroup.body')}
      closable={false}
      footerClassName="mt-5"
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            busy={busy}
            type="submit"
            form={formId}
            disabled={!canCreate}
            data-testid="new-group-create"
          >
            {busy ? (
              t('bots.newGroup.creating')
            ) : (
              <>
                <Plus size={11} />
                {t('bots.newGroup.create')}
              </>
            )}
          </Button>
        </>
      }
    >
      <Form id={formId} onSubmit={(event) => { event.preventDefault(); void create() }}>
        <Field layout="stack" label={t('bots.newGroup.name')} className="mt-4">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
            data-testid="new-group-name"
          />
        </Field>
        <span className="mt-3 block text-[10px] uppercase tracking-wide text-muted-foreground">
          {t('bots.newGroup.members')}
        </span>
        <div className="mt-1 max-h-40 space-y-0.5 overflow-y-auto rounded border border-border bg-background p-1">
          {bots.length === 0 ? (
            <p className="px-2 py-3 text-[11px] text-muted-foreground">
              {t('bots.newGroup.noBots')}
            </p>
          ) : (
            bots.map((bot) => {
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
                        checked
                          ? current.filter((id) => id !== bot.id)
                          : [...current, bot.id]
                      )
                    }
                    data-testid={`new-group-member-${bot.id}`}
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
                  <span className="truncate text-[10px] text-muted-foreground">{bot.role}</span>
                </label>
              )
            })
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Field layout="stack" label={t('bots.newGroup.defaultBot')}>
            <Select
              value={defaultBotId}
              onChange={(event) => setDefaultBotId(event.target.value)}
              data-testid="new-group-default-bot"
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
              data-testid="new-group-reply-mode"
            >
              <option value="bot">{t('bots.reply.botShort')}</option>
              <option value="all">{t('bots.reply.all')}</option>
              <option value="mentions">{t('bots.reply.mentions')}</option>
            </Select>
          </Field>
        </div>
        <Field layout="stack" label={t('bots.newGroup.opening')} className="mt-3">
          <Textarea
            className="h-16"
            value={opening}
            onChange={(event) => setOpening(event.target.value)}
            maxLength={8_000}
            placeholder={t('bots.newGroup.openingPlaceholder')}
            data-testid="new-group-opening"
          />
        </Field>
      </Form>
    </Modal>
  )
}

