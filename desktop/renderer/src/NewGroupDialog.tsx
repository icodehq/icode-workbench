import { useEffect, useId, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupNameSuggestion,
  deriveGroupHostId,
  suggestedCoordinatorIndex,
} from '@shared/bot/group-pick'
import { createBotGroup } from '@shared/client/api/groups'
import type { Host } from '@shared/client/types/host'
import type { BotGroup, BotGroupReplyMode } from '@shared/client/types/group'
import { Alert, Button, Checkbox, Dialog, Field, Input, Select } from '@shared/ui'
import { Search, Users } from '@shared/ui/icons'
import type { BotEntry } from './use-bot-directory'
import { describeGroupError, formatGroupNameSuggestion, replyModeLabel } from './group/form'
import { CoordinatorPicker } from './group/CoordinatorPicker'
import { useT } from './i18n'

export interface NewGroupDialogProps {
  open: boolean
  hosts: Host[]
  entries: BotEntry[]
  localHostId: string | null
  onClose: () => void
  onCreated: (group: BotGroup) => void
}

type ReplyChoice =
  | { kind: 'auto' }
  | { kind: 'bot'; key: string }
  | { kind: 'all' }
  | { kind: 'mentions' }

function hostDisplayName(host: Host, localHostId: string | null, t: (key: string, params?: Record<string, string | number>) => string): string {
  return host.id === localHostId ? t('{name} (Local)', { name: host.name }) : host.name
}

export function NewGroupDialog({
  open,
  hosts,
  entries,
  localHostId,
  onClose,
  onCreated,
}: NewGroupDialogProps) {
  const t = useT()
  const formId = useId()
  const [name, setName] = useState('')
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [replyChoice, setReplyChoice] = useState<ReplyChoice>({ kind: 'auto' })
  const [hostOverride, setHostOverride] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setSelectedKeys([])
    setQuery('')
    setReplyChoice({ kind: 'auto' })
    setHostOverride(null)
    setError(null)
    setSaving(false)
  }, [open])

  const onlineHosts = useMemo(() => hosts.filter((host) => host.online), [hosts])
  const bots = useMemo(
    () => entries.filter((entry) => entry.host.online && !entry.host.revoked),
    [entries],
  )
  const botsByKey = useMemo(() => new Map(bots.map((entry) => [entry.key, entry])), [bots])
  const hostById = useMemo(() => {
    const map = new Map<string, Host>()
    for (const host of hosts) map.set(host.id, host)
    for (const entry of bots) {
      if (!map.has(entry.host.id)) map.set(entry.host.id, entry.host)
    }
    return map
  }, [bots, hosts])

  const selectedEntries = useMemo(
    () => selectedKeys.flatMap((key) => botsByKey.get(key) ?? []),
    [botsByKey, selectedKeys],
  )
  const suggestion = useMemo(
    () => (name.trim() === '' ? botGroupNameSuggestion(selectedEntries.map((entry) => entry.bot.name)) : null),
    [name, selectedEntries],
  )
  const suggestionText = suggestion === null ? null : formatGroupNameSuggestion(suggestion, t)

  const hostsInSelection = useMemo(() => {
    const out: string[] = []
    for (const entry of selectedEntries) {
      if (!out.includes(entry.host.id)) out.push(entry.host.id)
    }
    return out
  }, [selectedEntries])
  const derivedHostId = deriveGroupHostId(hostsInSelection, localHostId)
  const roomHostId = hostOverride !== null && hostsInSelection.includes(hostOverride)
    ? hostOverride
    : derivedHostId
  const roomHost = roomHostId === null ? null : hostById.get(roomHostId) ?? null
  const selectionHosts = hostsInSelection
    .map((hostId) => hostById.get(hostId))
    .filter((host): host is Host => host !== undefined)

  useEffect(() => {
    if (hostOverride !== null && !hostsInSelection.includes(hostOverride)) {
      setHostOverride(null)
    }
  }, [hostOverride, hostsInSelection])

  const coordinatorIndex = suggestedCoordinatorIndex(
    selectedEntries.map((entry) => ({ role: entry.bot.role })),
  )
  const explicitCoordinator = replyChoice.kind === 'bot'
    ? selectedEntries.find((entry) => entry.key === replyChoice.key)
    : undefined
  const coordinatorEntry = replyChoice.kind === 'all' || replyChoice.kind === 'mentions'
    ? undefined
    : explicitCoordinator ?? (coordinatorIndex >= 0 ? selectedEntries[coordinatorIndex] : undefined)
  const effectiveReplyMode: BotGroupReplyMode | null = selectedEntries.length === 0
    ? null
    : replyChoice.kind === 'all'
      ? { kind: 'all' }
      : replyChoice.kind === 'mentions'
        ? { kind: 'mentions' }
        : coordinatorEntry !== undefined
          ? { kind: 'bot', botId: coordinatorEntry.bot.id }
          : { kind: 'mentions' }

  const duplicateNames = useMemo(() => {
    const names = new Set<string>()
    for (const entry of selectedEntries) {
      const key = entry.bot.name.trim().toLocaleLowerCase()
      if (names.has(key)) return true
      names.add(key)
    }
    return false
  }, [selectedEntries])

  const hasOnlineHosts = onlineHosts.length > 0
  const missing = !hasOnlineHosts
    ? t('No computers are online. Connect a host to create a group chat.')
    : bots.length === 0
      ? t('No bots are available yet. Create a bot first.')
      : selectedEntries.length < 2
        ? t('Pick 2 or more bots')
        : name.trim() === ''
          ? t('Name the group')
          : duplicateNames
            ? t('Bot names must be distinct in a room.')
            : roomHostId === null
              ? t('Pick 2 or more bots')
              : null

  const grouped = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, { host: Host; entries: BotEntry[] }>()
    for (const entry of bots) {
      let bucket = map.get(entry.host.id)
      if (bucket === undefined) {
        bucket = { host: entry.host, entries: [] }
        map.set(entry.host.id, bucket)
        order.push(entry.host.id)
      }
      bucket.entries.push(entry)
    }
    return order.map((hostId) => map.get(hostId)!)
  }, [bots])
  const showHostHeaders = grouped.length > 1
  const needle = query.trim().toLocaleLowerCase()
  const filteredGrouped = useMemo(
    () => grouped
      .map((group) => ({
        ...group,
        entries: needle === ''
          ? group.entries
          : group.entries.filter((entry) => (
              entry.bot.name.toLocaleLowerCase().includes(needle) ||
              entry.bot.role.toLocaleLowerCase().includes(needle)
            )),
      }))
      .filter((group) => group.entries.length > 0),
    [grouped, needle],
  )
  const noMatches = needle !== '' && filteredGrouped.length === 0

  function toggle(entry: BotEntry): void {
    const key = entry.key
    setSelectedKeys((current) => (
      current.includes(key) ? current.filter((candidate) => candidate !== key) : [...current, key]
    ))
    setReplyChoice((current) => (
      current.kind === 'bot' && current.key === key ? { kind: 'auto' } : current
    ))
    setError(null)
  }

  function onNameKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Tab' || event.shiftKey || suggestionText === null) return
    event.preventDefault()
    setName(suggestionText)
  }

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault()
    if (saving || missing !== null || effectiveReplyMode === null || roomHostId === null) return
    setSaving(true)
    setError(null)
    try {
      const result = await createBotGroup(roomHostId, {
        name: name.trim(),
        members: selectedEntries.map((entry) => ({ hostId: entry.host.id, botId: entry.bot.id })),
        replyMode: effectiveReplyMode,
      })
      onCreated(result.group)
    } catch (cause) {
      setError(describeGroupError(cause, t('The group chat could not be created.'), t))
    } finally {
      setSaving(false)
    }
  }

  function close(): void {
    if (saving) return
    onClose()
  }

  const replySummary = effectiveReplyMode === null
    ? ''
    : replyModeLabel(
        effectiveReplyMode,
        selectedEntries.map((entry) => ({ botId: entry.bot.id, name: entry.bot.name })),
        t,
      )

  return (
    <Dialog
      open={open}
      title={t('New group')}
      description={t('Bots in a group share one room.')}
      onClose={close}
      footer={(
        <>
          {missing !== null ? (
            <span className="mr-auto text-[10.5px] text-muted">{missing}</span>
          ) : (
            <span className="mr-auto text-[10.5px] text-muted">
              {t('{count} members · Replies: {value}', {
                count: selectedEntries.length,
                value: replySummary,
              })}
            </span>
          )}
          <Button variant="ghost" disabled={saving} onClick={close}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={saving || missing !== null}
            onClick={() => { void submit() }}
          >
            {t('Create group')}
          </Button>
        </>
      )}
    >
      <form id={formId} className="space-y-4" onSubmit={(event) => { void submit(event) }}>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        <Field label={t('Name')} required>
          <div className="flex items-center gap-2">
            <div className="grid size-9 shrink-0 place-items-center rounded-md border border-line bg-canvas">
              {selectedEntries.length > 0 ? (
                <BotGroupFaces
                  members={selectedEntries.map((entry) => ({
                    id: entry.key,
                    botId: entry.bot.id,
                    name: entry.bot.name,
                    role: entry.bot.role,
                    avatarSprite: entry.bot.avatarSprite,
                    avatarAccent: entry.bot.avatarAccent,
                    avatarShape: entry.bot.avatarShape,
                    avatarColor: entry.bot.avatarColor,
                  }))}
                />
              ) : (
                <Users className="h-4 w-4 text-muted" aria-hidden="true" />
              )}
            </div>
            <Input
              value={name}
              placeholder={t('Name your group')}
              maxLength={BOT_GROUP_NAME_MAX_LENGTH}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              onKeyDown={onNameKeyDown}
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
              <span className="text-[10.5px] text-muted">
                {t('Pick at least 2 bots.')}
              </span>
              <span className="text-[10.5px] tabular-nums text-muted" data-group-picked-count="">
                {t('{count} picked', { count: selectedEntries.length })}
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
              disabled={saving || bots.length === 0}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div
              className="max-h-[30dvh] space-y-2 overflow-y-auto rounded-md border border-line bg-canvas p-1.5"
              role="group"
              aria-label={t('Members')}
            >
              {bots.length === 0 ? (
                <p className="px-1.5 py-2 text-[11px] text-muted">
                  {t('No bots are available yet. Create a bot first.')}
                </p>
              ) : noMatches ? (
                <p className="px-1.5 py-2 text-[11px] text-muted" role="status">{t('No matches')}</p>
              ) : filteredGrouped.map((group) => (
                <div key={group.host.id} className="space-y-0.5">
                  {showHostHeaders ? (
                    <div className="flex items-center gap-1.5 px-1.5 pt-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                      <span>{group.host.name}</span>
                      {group.host.id === localHostId ? (
                        <span className="rounded bg-panel-raised px-1 py-0.5 text-[9px] normal-case tracking-normal text-ink">
                          {t('Local')}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {group.entries.map((entry) => (
                    <Checkbox
                      key={entry.key}
                      checked={selectedKeys.includes(entry.key)}
                      disabled={saving}
                      data-bot-key={entry.key}
                      onChange={() => toggle(entry)}
                      className="rounded-md px-1.5 py-1.5 hover:bg-panel-raised"
                    >
                      <span className="flex items-center gap-2">
                        <BotAvatar
                          sprite={entry.bot.avatarSprite}
                          accent={entry.bot.avatarAccent}
                          shape={entry.bot.avatarShape}
                          color={entry.bot.avatarColor}
                          name={entry.bot.name}
                          role={entry.bot.role}
                          seed={entry.bot.id}
                          variant="compact"
                          className="h-5 w-5 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium text-ink">{entry.bot.name}</span>
                          {entry.bot.role !== '' ? (
                            <span className="block truncate text-[10.5px] text-muted">{entry.bot.role}</span>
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
            {selectedEntries.length > 0 && roomHost !== null ? (
              selectionHosts.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted">
                  <span>{t('Shared workspace on')}</span>
                  <div className="w-52">
                    <Select
                      size="small"
                      value={roomHostId ?? ''}
                      aria-label={t('Shared workspace on')}
                      disabled={saving}
                      onChange={(event) => {
                        setHostOverride(event.target.value)
                        setError(null)
                      }}
                    >
                      {selectionHosts.map((host) => (
                        <option key={host.id} value={host.id}>
                          {hostDisplayName(host, localHostId, t)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
              ) : (
                <p
                  className="text-[10.5px] leading-snug text-muted"
                  data-group-room-host={roomHost.id}
                >
                  {t('Shared workspace on {host}', {
                    host: hostDisplayName(roomHost, localHostId, t),
                  })}
                </p>
              )
            ) : null}
          </div>
        </Field>

        <Field
          label={t('Coordinator')}
          hint={t("Answers posts that don't mention anyone and can @ other members to hand off.")}
        >
          <CoordinatorPicker
            options={selectedEntries.map((entry) => ({
              key: entry.key,
              botId: entry.bot.id,
              name: entry.bot.name,
              role: entry.bot.role,
              avatarSprite: entry.bot.avatarSprite,
              avatarAccent: entry.bot.avatarAccent,
              avatarShape: entry.bot.avatarShape,
              avatarColor: entry.bot.avatarColor,
            }))}
            value={effectiveReplyMode ?? { kind: 'mentions' }}
            disabled={saving}
            onChange={(mode) => {
              if (mode.kind === 'bot') {
                const entry = selectedEntries.find((candidate) => candidate.bot.id === mode.botId)
                if (entry !== undefined) {
                  setReplyChoice({ kind: 'bot', key: entry.key })
                  return
                }
              }
              setReplyChoice(mode.kind === 'all' ? { kind: 'all' } : { kind: 'mentions' })
            }}
          />
        </Field>
      </form>
    </Dialog>
  )
}
