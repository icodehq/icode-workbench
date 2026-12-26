import { useEffect, useMemo, useState } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import type { Host } from '@shared/client/types/host'
import type { BotGroup } from '@shared/client/types/group'
import { addBotGroupMember, removeBotGroupMember } from '@shared/client/api/groups'
import { Alert, Button, Checkbox, Dialog } from '@shared/ui'
import type { BotEntry } from '../use-bot-directory'
import { useT } from '../i18n'
import { describeGroupError } from './form'

interface MemberOption {
  key: string
  hostId: string
  botId: string
  name: string
  role: string
  avatarShape: string
  avatarColor: string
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
}: BotGroupMembersDialogProps) {
  const t = useT()
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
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
        hostName: hostNames.get(member.botHostId) ?? member.hostName,
        hostOnline: member.hostOnline,
        memberId: member.id,
      })
    }
    return out
  }, [entries, group.members, hosts])

  const memberByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const member of group.members) map.set(`${member.botHostId}:${member.botId}`, member.id)
    return map
  }, [group.members])

  const initialSelected = useMemo(() => new Set(memberByKey.keys()), [memberByKey])

  useEffect(() => {
    if (!open) return
    setSelected(new Set(initialSelected))
    setBusy(false)
    setError(null)
    // Reset only when the dialog opens or the room changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group.id])

  const selectedOptions = options.filter((option) => selected.has(option.key))
  const hasLocal = selectedOptions.some((option) => option.hostId === group.hostId)
  const duplicateName = (() => {
    const names = new Set<string>()
    for (const option of selectedOptions) {
      const key = option.name.trim().toLowerCase()
      if (names.has(key)) return true
      names.add(key)
    }
    return false
  })()
  const validation = !hasLocal
    ? t('A group needs at least one bot on this computer.')
    : duplicateName
      ? t('Bot names must be distinct in a room.')
      : null

  const additions = selectedOptions.filter((option) => !memberByKey.has(option.key))
  const removals = group.members.filter((member) => !selected.has(`${member.botHostId}:${member.botId}`))
  const changed = additions.length > 0 || removals.length > 0

  function toggle(key: string): void {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    setError(null)
  }

  async function apply(): Promise<void> {
    if (busy || validation !== null || !changed) return
    setBusy(true)
    setError(null)
    let latest = group
    try {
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

  return (
    <Dialog
      open={open}
      title={t('Add or remove members')}
      description={t('Choose bots for {room}. At least one bot must run on {host}.', {
        room: group.name,
        host: group.hostName,
      })}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={busy || validation !== null || !changed}
            onClick={() => { void apply() }}
          >
            {t('Apply changes')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        {validation !== null && changed ? <Alert type="warning" showIcon message={validation} /> : null}
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        <div className="max-h-[48dvh] space-y-3 overflow-y-auto pr-0.5">
          {grouped.length === 0 ? (
            <p className="text-[11.5px] text-muted">{t('No bots are available on the connected computers yet.')}</p>
          ) : grouped.map((section) => (
            <div key={section.hostId} className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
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
                {!section.hostOnline ? <span className="normal-case tracking-normal text-faint">· {t('Offline')}</span> : null}
              </div>
              {section.items.map((option) => (
                <Checkbox
                  key={option.key}
                  checked={selected.has(option.key)}
                  disabled={busy}
                  onChange={() => toggle(option.key)}
                  className="rounded-md border border-line px-2.5 py-2 transition-colors hover:bg-panel-raised"
                >
                  <span className="flex items-center gap-2">
                    <BotAvatar shape={option.avatarShape} color={option.avatarColor} seed={option.botId} className="h-5 w-5" />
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
      </div>
    </Dialog>
  )
}
