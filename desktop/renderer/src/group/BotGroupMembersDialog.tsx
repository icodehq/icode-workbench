import { useEffect, useMemo, useState } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupNameSuggestion,
  sameReplyMode,
} from '@shared/bot/group-pick'
import { addBotGroupMember, removeBotGroupMember, updateBotGroup } from '@shared/client/api/groups'
import type { Host } from '@shared/client/types/host'
import type { BotGroup, BotGroupReplyMode, BotGroupUpdateInput } from '@shared/client/types/group'
import { Alert, Button, Checkbox, Dialog, Field, Input } from '@shared/ui'
import { Search } from '@shared/ui/icons'
import type { BotEntry } from '../use-bot-directory'
import { useT } from '../i18n'
import { CoordinatorPicker } from './CoordinatorPicker'
import { describeGroupError, formatGroupNameSuggestion, replyModeLabel } from './form'

interface MemberOption {
  key: string
  hostId: string
  botId: string
  name: string
  role: string
  avatarShape: string
  avatarColor: string
  avatarSprite?: string
  avatarAccent?: string
  hostName: string
  hostOnline: boolean
  memberId?: string
}

export interface BotGroupMembersDialogProps {
  open: boolean
  group: BotGroup
  entries: BotEntry[]
  hosts: Host[]
  localHostId: string | null
  onClose: () => void
  onGroupUpdated: (group: BotGroup) => void
  onApplied: () => void
  /** Opens the workspace's delete confirmation; omitted when delete is unavailable. */
  onRequestDelete?: (group: BotGroup) => void
}

export function BotGroupMembersDialog({
  open,
  group,
  entries,
  hosts,
  localHostId,
  onClose,
  onGroupUpdated,
  onApplied,
  onRequestDelete,
}: BotGroupMembersDialogProps) {
  const t = useT()
  const [name, setName] = useState(group.name)
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => [])
  const [query, setQuery] = useState('')
  const [replyMode, setReplyMode] = useState<BotGroupReplyMode>(group.replyMode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const options = useMemo<MemberOption[]>(() => {
    const out: MemberOption[] = []
    const seen = new Set<string>()
    const hostNames = new Map(hosts.map((host) => [host.id, host.name]))
    for (const entry of entries) {
      if (!entry.host.online) continue
      const key = `${entry.host.id}:${entry.bot.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        hostId: entry.host.id,
        botId: entry.bot.id,
        name: entry.bot.name,
        role: entry.bot.role,
        avatarShape: entry.bot.avatarShape,
        avatarColor: entry.bot.avatarColor,
        avatarSprite: entry.bot.avatarSprite,
        avatarAccent: entry.bot.avatarAccent,
        hostName: entry.host.name,
        hostOnline: true,
      })
    }
    for (const member of group.members) {
      const key = `${member.botHostId}:${member.botId}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        key,
        hostId: member.botHostId,
        botId: member.botId,
        name: member.name,
        role: member.role,
        avatarShape: member.avatarShape,
        avatarColor: member.avatarColor,
        avatarSprite: member.avatarSprite,
        avatarAccent: member.avatarAccent,
        hostName: hostNames.get(member.botHostId) ?? member.hostName,
        hostOnline: member.hostOnline,
        memberId: member.id,
      })
    }
    return out
  }, [entries, group.members, hosts])
  const optionByKey = useMemo(() => new Map(options.map((option) => [option.key, option])), [options])

  const memberByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const member of group.members) map.set(`${member.botHostId}:${member.botId}`, member.id)
    return map
  }, [group.members])
  const savedKeys = useMemo(
    () => group.members.map((member) => `${member.botHostId}:${member.botId}`),
    [group.members],
  )

  useEffect(() => {
    if (!open) return
    setName(group.name)
    setSelectedKeys(savedKeys)
    setQuery('')
    setReplyMode(group.replyMode)
    setBusy(false)
    setError(null)
    // Reset only when the dialog opens or the room changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group.id])

  const selectedOptions = useMemo(
    () => selectedKeys.flatMap((key) => {
      const option = optionByKey.get(key)
      return option === undefined ? [] : [option]
    }),
    [optionByKey, selectedKeys],
  )
  const hasRoomMember = selectedOptions.some((option) => option.hostId === group.hostId)
  const duplicateNames = useMemo(() => {
    const names = new Set<string>()
    for (const option of selectedOptions) {
      const key = option.name.trim().toLocaleLowerCase()
      if (names.has(key)) return true
      names.add(key)
    }
    return false
  }, [selectedOptions])
  const trimmedName = name.trim()
  const missing = selectedOptions.length === 0
    ? t('Pick a bot')
    : !hasRoomMember
      ? t('A group needs at least one bot on this computer.')
      : trimmedName === ''
        ? t('Name the group')
        : duplicateNames
          ? t('Bot names must be distinct in a room.')
          : null

  const currentReplyMode = group.replyMode
  const defaultReplier = currentReplyMode.kind === 'bot'
    ? group.members.find((member) => member.botId === currentReplyMode.botId)
    : undefined
  const defaultReplierKey = defaultReplier === undefined
    ? null
    : `${defaultReplier.botHostId}:${defaultReplier.botId}`
  const removedDefault = defaultReplierKey !== null && !selectedKeys.includes(defaultReplierKey)

  const effectiveReplyMode: BotGroupReplyMode = replyMode.kind === 'bot'
    && !selectedOptions.some((option) => option.botId === replyMode.botId)
    ? { kind: 'mentions' }
    : replyMode

  const additions = selectedOptions.filter((option) => !memberByKey.has(option.key))
  const removals = group.members.filter((member) => !selectedKeys.includes(`${member.botHostId}:${member.botId}`))
  const nameChanged = trimmedName !== group.name
  const replyChanged = !sameReplyMode(effectiveReplyMode, group.replyMode)
  const changed = nameChanged || replyChanged || additions.length > 0 || removals.length > 0

  const suggestion = trimmedName === ''
    ? botGroupNameSuggestion(selectedOptions.map((option) => option.name))
    : null
  const suggestionText = suggestion === null ? null : formatGroupNameSuggestion(suggestion, t)

  function toggle(option: MemberOption): void {
    setSelectedKeys((current) => (
      current.includes(option.key)
        ? current.filter((key) => key !== option.key)
        : [...current, option.key]
    ))
    if (selectedKeys.includes(option.key) && replyMode.kind === 'bot' && replyMode.botId === option.botId) {
      setReplyMode({ kind: 'mentions' })
    }
    setError(null)
  }

  async function apply(): Promise<void> {
    if (busy || missing !== null || !changed) return
    setBusy(true)
    setError(null)
    let latest = group
    try {
      const hasMemberChanges = additions.length > 0 || removals.length > 0
      if (!hasMemberChanges) {
        const patch: BotGroupUpdateInput = {}
        if (nameChanged) patch.name = trimmedName
        if (replyChanged) patch.replyMode = effectiveReplyMode
        if (nameChanged || replyChanged) {
          const result = await updateBotGroup(group.id, patch)
          latest = result.group
          onGroupUpdated(latest)
        }
      } else {
        if (nameChanged) {
          const result = await updateBotGroup(group.id, { name: trimmedName })
          latest = result.group
          onGroupUpdated(latest)
        }
        for (const option of additions) {
          const result = await addBotGroupMember(group.id, option.hostId, option.botId)
          latest = result.group
          onGroupUpdated(latest)
        }
        for (const member of removals) {
          const result = await removeBotGroupMember(group.id, member.id)
          latest = result.group
          onGroupUpdated(latest)
        }
        if (!sameReplyMode(effectiveReplyMode, latest.replyMode)) {
          const result = await updateBotGroup(group.id, { replyMode: effectiveReplyMode })
          latest = result.group
          onGroupUpdated(latest)
        }
      }
      onApplied()
      onClose()
    } catch (cause) {
      if (latest !== group) onGroupUpdated(latest)
      setError(describeGroupError(cause, t('The members could not be updated.'), t))
    } finally {
      setBusy(false)
    }
  }

  const grouped = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, MemberOption[]>()
    for (const option of options) {
      let list = map.get(option.hostId)
      if (list === undefined) {
        list = []
        map.set(option.hostId, list)
        order.push(option.hostId)
      }
      list.push(option)
    }
    return order.map((hostId) => ({
      hostId,
      hostName: map.get(hostId)?.[0]?.hostName ?? hostId,
      hostOnline: map.get(hostId)?.[0]?.hostOnline ?? false,
      items: map.get(hostId) ?? [],
    }))
  }, [options])
  const showHostHeaders = grouped.length > 1
  const needle = query.trim().toLocaleLowerCase()
  const filteredGrouped = useMemo(
    () => grouped
      .map((section) => ({
        ...section,
        items: needle === ''
          ? section.items
          : section.items.filter((option) => (
              option.name.toLocaleLowerCase().includes(needle) ||
              option.role.toLocaleLowerCase().includes(needle)
            )),
      }))
      .filter((section) => section.items.length > 0),
    [grouped, needle],
  )
  const noMatches = needle !== '' && filteredGrouped.length === 0

  const replySummary = replyModeLabel(
    effectiveReplyMode,
    selectedOptions.map((option) => ({ botId: option.botId, name: option.name })),
    t,
  )

  return (
    <Dialog
      open={open}
      title={t('Manage members')}
      description={t('Bots in a group share one room.')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={(
        <>
          {onRequestDelete !== undefined ? (
            <Button
              variant="ghost"
              tone="danger"
              size="sm"
              disabled={busy}
              onClick={() => onRequestDelete(group)}
            >
              {t('Delete group')}
            </Button>
          ) : null}
          <span className="mr-auto text-[10.5px] text-muted">
            {missing ?? (changed
              ? t('{count} members · Replies: {value}', {
                  count: selectedOptions.length,
                  value: replySummary,
                })
              : null)}
          </span>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={busy || missing !== null || !changed}
            onClick={() => { void apply() }}
          >
            {t('Apply changes')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        <Field label={t('Name')} required>
          <div className="flex items-center gap-2">
            <div className="grid size-9 shrink-0 place-items-center rounded-md border border-line bg-canvas">
              <BotGroupFaces
                members={selectedOptions.map((option) => ({
                  id: option.key,
                  botId: option.botId,
                  name: option.name,
                  role: option.role,
                  avatarSprite: option.avatarSprite,
                  avatarAccent: option.avatarAccent,
                  avatarShape: option.avatarShape,
                  avatarColor: option.avatarColor,
                }))}
              />
            </div>
            <Input
              value={name}
              placeholder={t('Name your group')}
              maxLength={BOT_GROUP_NAME_MAX_LENGTH}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Tab' && !event.shiftKey && suggestionText !== null) {
                  event.preventDefault()
                  setName(suggestionText)
                }
              }}
            />
          </div>
          {suggestionText !== null ? (
            <div className="mt-1 flex h-4 items-center">
              <button
                type="button"
                className="inline-flex min-w-0 items-center gap-1 text-[10.5px] text-muted hover:text-ink"
                onClick={() => setName(suggestionText)}
              >
                <span className="truncate">{t('Use “{name}”', { name: suggestionText })}</span>
                <kbd className="rounded border border-line px-1 font-mono text-[9px]">{t('Tab key')}</kbd>
              </button>
            </div>
          ) : null}
        </Field>

        <Field label={t('Members')} required>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] text-muted">{t('At least one bot on this computer.')}</span>
              <span className="text-[10.5px] tabular-nums text-muted">
                {t('{count} picked', { count: selectedOptions.length })}
              </span>
            </div>
            <Input
              size="small"
              value={query}
              placeholder={t('Filter bots')}
              aria-label={t('Filter bots')}
              prefix={<Search className="h-3.5 w-3.5" aria-hidden="true" />}
              allowClear
              autoComplete="off"
              disabled={busy || options.length === 0}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="max-h-[34dvh] space-y-2 overflow-y-auto rounded-md border border-line bg-canvas p-1.5">
              {options.length === 0 ? (
                <p className="px-1.5 py-2 text-[11px] text-muted">
                  {t('No bots are available on the connected computers yet.')}
                </p>
              ) : noMatches ? (
                <p className="px-1.5 py-2 text-[11px] text-muted" role="status">{t('No matches')}</p>
              ) : filteredGrouped.map((section) => (
                <div key={section.hostId} className="space-y-0.5">
                  {showHostHeaders ? (
                    <div className="flex items-center gap-1.5 px-1.5 pt-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                      <span>{section.hostName}</span>
                      {section.hostId === localHostId ? (
                        <span className="rounded bg-panel-raised px-1 py-0.5 text-[9px] normal-case tracking-normal text-ink">
                          {t('Local')}
                        </span>
                      ) : section.hostId === group.hostId ? (
                        <span className="rounded bg-panel-raised px-1 py-0.5 text-[9px] normal-case tracking-normal text-ink">
                          {t('Room host')}
                        </span>
                      ) : null}
                      {!section.hostOnline ? (
                        <span className="normal-case tracking-normal text-muted">· {t('Offline')}</span>
                      ) : null}
                    </div>
                  ) : null}
                  {section.items.map((option) => (
                    <Checkbox
                      key={option.key}
                      checked={selectedKeys.includes(option.key)}
                      disabled={busy}
                      onChange={() => toggle(option)}
                      className="rounded-md border border-transparent px-2 py-1.5 transition-colors hover:bg-panel-raised"
                    >
                      <span className="flex items-center gap-2">
                        <BotAvatar
                          sprite={option.avatarSprite}
                          accent={option.avatarAccent}
                          shape={option.avatarShape}
                          color={option.avatarColor}
                          name={option.name}
                          role={option.role}
                          seed={option.botId}
                          variant="compact"
                          className="h-5 w-5 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium text-ink">{option.name}</span>
                          {option.role !== '' ? (
                            <span className="block truncate text-[10.5px] text-muted">{option.role}</span>
                          ) : null}
                        </span>
                      </span>
                    </Checkbox>
                  ))}
                </div>
              ))}
            </div>
            {duplicateNames ? (
              <p className="text-[10.5px] leading-snug text-danger">
                {t('Bot names must be distinct in a room.')}
              </p>
            ) : null}
          </div>
        </Field>

        <Field
          label={t('Coordinator')}
          hint={t("Answers posts that don't mention anyone and can @ other members to hand off.")}
        >
          <CoordinatorPicker
            options={selectedOptions.map((option) => ({
              key: option.key,
              botId: option.botId,
              name: option.name,
              role: option.role,
              avatarShape: option.avatarShape,
              avatarColor: option.avatarColor,
            }))}
            value={effectiveReplyMode}
            disabled={busy}
            onChange={(mode) => setReplyMode(mode)}
          />
        </Field>

        {removedDefault && effectiveReplyMode.kind === 'mentions' && defaultReplier !== undefined ? (
          <p className="text-[10.5px] leading-snug text-muted">
            {t('Removing {name} changes Replies to Only when mentioned.', { name: defaultReplier.name })}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
