import { useEffect, useId, useMemo, useState, type FormEvent } from 'react'

import { createBotGroup } from '@shared/client/api/groups'
import type { Host } from '@shared/client/types/host'
import type { BotGroup } from '@shared/client/types/group'
import { BotAvatar } from '@shared/bot/BotAvatar'
import { Alert, Button, Checkbox, Dialog, Field, Input, Select } from '@shared/ui'
import type { BotEntry } from './use-bot-directory'
import { describeGroupError } from './group/form'
import { useT } from './i18n'

export interface NewGroupDialogProps {
  open: boolean
  hosts: Host[]
  entries: BotEntry[]
  localHostId: string | null
  onClose: () => void
  onCreated: (group: BotGroup) => void
}

function chooseGroupHost(hosts: Host[], localHostId: string | null): string {
  const online = hosts.filter((host) => host.online)
  const local = online.find((host) => host.id === localHostId)
  if (local !== undefined) return local.id
  return online[0]?.id ?? ''
}

function hostLabel(host: Host, localHostId: string | null, t: (key: string) => string): string {
  const parts = [host.name]
  if (host.id === localHostId) parts.push(t('Local'))
  return parts.join(' · ')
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
  const [hostId, setHostId] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const onlineHosts = useMemo(() => hosts.filter((host) => host.online), [hosts])

  useEffect(() => {
    if (!open) return
    setName('')
    setHostId(chooseGroupHost(hosts, localHostId))
    setSelected(new Set())
    setError(null)
    setSaving(false)
    // Reset once per opening; host updates while open keep the chosen host.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    setHostId((current) => (
      current !== '' && onlineHosts.some((host) => host.id === current)
        ? current
        : chooseGroupHost(hosts, localHostId)
    ))
  }, [hosts, localHostId, onlineHosts, open])

  const bots = useMemo(() => entries.filter((entry) => entry.host.online), [entries])
  const grouped = useMemo(() => {
    const map = new Map<string, { hostName: string; hostId: string; entries: BotEntry[] }>()
    for (const entry of bots) {
      const existing = map.get(entry.host.id)
      if (existing === undefined) {
        map.set(entry.host.id, { hostName: entry.host.name, hostId: entry.host.id, entries: [entry] })
      } else {
        existing.entries.push(entry)
      }
    }
    return [...map.values()]
  }, [bots])

  const selectedEntries = bots.filter((entry) => selected.has(`${entry.host.id}:${entry.bot.id}`))
  const hasLocal = selectedEntries.some((entry) => entry.host.id === hostId)
  const duplicateNames = useMemo(() => {
    const names = new Set<string>()
    for (const entry of selectedEntries) {
      const key = entry.bot.name.trim().toLowerCase()
      if (names.has(key)) return true
      names.add(key)
    }
    return false
  }, [selectedEntries])

  const selectedHost = onlineHosts.find((host) => host.id === hostId)
  const validation = onlineHosts.length === 0
    ? t('No computers are online. Connect a host to create a group chat.')
    : name.trim() === ''
      ? t('Enter a room name.')
      : selectedEntries.length === 0 || !hasLocal
        ? t('Select at least one bot on {host}.', { host: selectedHost?.name ?? t('the room computer') })
        : duplicateNames
          ? t('Bot names must be distinct in a room.')
          : null

  function toggle(entry: BotEntry): void {
    const key = `${entry.host.id}:${entry.bot.id}`
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    setError(null)
  }

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault()
    if (saving || validation !== null) return
    setSaving(true)
    setError(null)
    try {
      const result = await createBotGroup(hostId, {
        name: name.trim(),
        members: selectedEntries.map((entry) => ({ hostId: entry.host.id, botId: entry.bot.id })),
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

  return (
    <Dialog
      open={open}
      title={t('New group chat')}
      description={t('Create a room where bots reply under your posts. Members can live on different computers.')}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" disabled={saving} onClick={close}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={saving || validation !== null}
            onClick={() => { void submit() }}
          >
            {t('Create group')}
          </Button>
        </>
      )}
    >
      <form id={formId} className="space-y-4" onSubmit={(event) => { void submit(event) }}>
        {onlineHosts.length === 0 ? (
          <Alert type="warning" showIcon message={validation ?? t('No computers are online. Connect a host to create a group chat.')} />
        ) : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        <Field label={t('Room name')} required>
          <Input
            value={name}
            placeholder={t('e.g. Release room')}
            maxLength={120}
            autoFocus
            disabled={saving}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
        </Field>
        <Field
          label={t('Room computer')}
          hint={t('The room’s shared workspace folder lives on this computer.')}
          required
        >
          <Select
            value={hostId}
            disabled={saving || onlineHosts.length === 0}
            onChange={(event) => {
              setHostId(event.target.value)
              setError(null)
            }}
          >
            {onlineHosts.map((host) => (
              <option key={host.id} value={host.id}>{hostLabel(host, localHostId, t)}</option>
            ))}
          </Select>
        </Field>
        <Field
          label={t('Members')}
          hint={t('Select bots from connected computers. At least one bot must be on {host}.', {
            host: selectedHost?.name ?? t('the room computer'),
          })}
          error={validation !== null && name.trim() !== '' ? validation : undefined}
          required
        >
          <div className="max-h-[34dvh] space-y-3 overflow-y-auto rounded-md border border-line bg-canvas p-2">
            {grouped.length === 0 ? (
              <p className="px-1 py-2 text-[11px] text-muted">{t('No bots are available yet. Create a bot first.')}</p>
            ) : grouped.map((section) => (
              <div key={section.hostId} className="space-y-1">
                <div className="flex items-center gap-1.5 px-1 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                  <span>{section.hostName}</span>
                  {section.hostId === hostId ? (
                    <span className="rounded bg-panel-raised px-1 py-0.5 text-[9px] normal-case tracking-normal text-ink">
                      {t('Room host')}
                    </span>
                  ) : null}
                  {section.hostId === localHostId ? (
                    <span className="rounded bg-panel-raised px-1 py-0.5 text-[9px] normal-case tracking-normal text-ink">
                      {t('Local')}
                    </span>
                  ) : null}
                </div>
                {section.entries.map((entry) => {
                  const key = `${entry.host.id}:${entry.bot.id}`
                  return (
                    <Checkbox
                      key={key}
                      checked={selected.has(key)}
                      disabled={saving}
                      onChange={() => toggle(entry)}
                      className="rounded px-1.5 py-1.5 hover:bg-panel-raised"
                    >
                      <span className="flex items-center gap-2">
                        <BotAvatar
                          shape={entry.bot.avatarShape}
                          color={entry.bot.avatarColor}
                          seed={entry.bot.id}
                          className="h-5 w-5"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium text-ink">{entry.bot.name}</span>
                          {entry.bot.role !== '' ? (
                            <span className="block truncate text-[10.5px] text-muted">{entry.bot.role}</span>
                          ) : null}
                        </span>
                      </span>
                    </Checkbox>
                  )
                })}
              </div>
            ))}
          </div>
        </Field>
      </form>
    </Dialog>
  )
}
