import { useEffect, useState } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import {
  memberPresenceLabelKey,
  memberPresenceTone,
} from '@shared/bot/group-status'
import type { BotGroup, BotGroupMember } from '@shared/client/types/group'
import { Button, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { MessageSquare, Plus, Trash2 } from '@shared/ui/icons'
import { SessionIcon } from '@shared/workbench/icons'
import { useT } from '../i18n'

export interface BotGroupMembersPanelProps {
  group: BotGroup
  localHostId: string | null
  onOpenBotChat: (member: BotGroupMember) => void
  onMentionMember: (member: BotGroupMember) => void
  onMakeCoordinator: (member: BotGroupMember) => void
  onRequestRemove: (member: BotGroupMember) => void
  onStopMember?: (member: BotGroupMember) => void
  onManageMembers: () => void
}

export function memberHostLabel(
  member: BotGroupMember,
  localHostId: string | null,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const isLocal = localHostId !== null && member.botHostId === localHostId
  if (isLocal) return member.hostName
  if (localHostId !== null) return t('{host} (paired)', { host: member.hostName })
  return member.hostName
}

export function BotGroupMembersPanel({
  group,
  localHostId,
  onOpenBotChat,
  onMentionMember,
  onMakeCoordinator,
  onRequestRemove,
  onStopMember,
  onManageMembers,
}: BotGroupMembersPanelProps) {
  const t = useT()
  const [menu, setMenu] = useState<{ memberId: string; anchor: MenuAnchor } | null>(null)
  const menuMember = menu === null
    ? undefined
    : group.members.find((member) => member.id === menu.memberId)
  const currentReplyMode = group.replyMode
  const coordinator = currentReplyMode.kind === 'bot'
    ? group.members.find((member) => member.botId === currentReplyMode.botId)
    : undefined

  useEffect(() => {
    if (menu === null) return
    const closeOnOutsideContext = (event: MouseEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('[role="menu"]') !== null) return
      setMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('contextmenu', closeOnOutsideContext, true)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('contextmenu', closeOnOutsideContext, true)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [menu])

  function openMenu(member: BotGroupMember, anchor: MenuAnchor): void {
    setMenu({ memberId: member.id, anchor })
  }

  function menuItemsFor(member: BotGroupMember): MenuItem[] {
    const localMembers = group.members.filter((candidate) => candidate.botHostId === group.hostId)
    const removeDisabled = member.botHostId === group.hostId && localMembers.length <= 1
    const isCoordinator = coordinator?.id === member.id
    return [
      {
        key: 'open',
        label: t('Open {name}’s chat', { name: member.name }),
        icon: <SessionIcon />,
        onSelect: () => onOpenBotChat(member),
      },
      {
        key: 'mention',
        label: t('Mention @{name}', { name: member.name }),
        icon: <MessageSquare className="h-3.5 w-3.5" />,
        onSelect: () => onMentionMember(member),
      },
      {
        key: 'coordinator',
        label: t('Make coordinator'),
        disabled: isCoordinator,
        title: isCoordinator ? t('Already coordinator') : undefined,
        onSelect: () => onMakeCoordinator(member),
      },
      {
        key: 'stop',
        label: t('Stop member'),
        disabled: onStopMember === undefined || member.presence === 'idle',
        title: member.presence === 'idle' ? t('This member is not running a turn') : undefined,
        onSelect: () => onStopMember?.(member),
      },
      {
        key: 'remove',
        label: t('Remove {name} from room…', { name: member.name }),
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        separatorBefore: true,
        disabled: removeDisabled,
        title: removeDisabled ? t('A group needs at least one bot on this computer') : undefined,
        onSelect: () => onRequestRemove(member),
      },
    ]
  }

  const count = group.members.length
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="group-members-head">
        <span className="text-[11px] text-muted">
          {count === 1
            ? t('1 bot · mention with @Name')
            : t('{count} bots · mention with @Name', { count })}
        </span>
      </div>
      <div className="group-member-list" aria-label={t('Room members')}>
        {group.members.length === 0 ? (
          <div className="px-2 py-6 text-center text-[11px] leading-relaxed text-muted">
            {t('No members yet. Add a bot to this room to get started.')}
          </div>
        ) : group.members.map((member) => {
          const presence = memberPresenceLabelKey(member.presence)
          const workers = member.activeWorkers ?? []
          const workerLabel = workers.length === 0
            ? null
            : t(workers.length === 1 ? '{count} worker' : '{count} workers', { count: workers.length })
          const roleLine = [
            member.role !== '' ? member.role : null,
            memberHostLabel(member, localHostId, t),
          ].filter((value): value is string => value !== null && value !== '').join(' · ')
          const workerTitle = workers.length === 0
            ? undefined
            : workers.map((worker) => worker.title !== '' ? worker.title : worker.id).join('\n')
          const isCoordinator = coordinator?.id === member.id
          return (
            <button
              key={member.id}
              type="button"
              className="group-member-row"
              data-group-member={member.name}
              data-group-host={member.botHostId === localHostId ? 'local' : 'remote'}
              data-group-coordinator={isCoordinator ? '' : undefined}
              aria-haspopup="menu"
              aria-label={t('{name}, {role}, {status}', {
                name: member.name,
                role: workerLabel === null ? roleLine : `${roleLine}, ${workerLabel}`,
                status: t(presence),
              })}
              title={workerTitle === undefined ? roleLine : `${roleLine}\n${workerTitle}`}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                openMenu(member, { x: rect.left + 12, y: rect.bottom, element: event.currentTarget })
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                openMenu(member, { x: event.clientX, y: event.clientY, element: event.currentTarget })
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                event.preventDefault()
                const rect = event.currentTarget.getBoundingClientRect()
                openMenu(member, { x: rect.left + 12, y: rect.bottom, element: event.currentTarget })
              }}
            >
              <BotAvatar
                sprite={member.avatarSprite}
                accent={member.avatarAccent}
                shape={member.avatarShape}
                color={member.avatarColor}
                name={member.name}
                role={member.role}
                seed={member.botId}
                variant="compact"
              />
              <span className="group-member-main">
                <span className="group-member-name-row">
                  <span className="group-member-name">{member.name}</span>
                  {isCoordinator ? (
                    <span className="group-member-tag">{t('Coordinator')}</span>
                  ) : null}
                  {workerLabel !== null ? (
                    <span
                      className="group-member-tag group-member-worker-tag"
                      data-group-member-workers={workers.length}
                      title={workerTitle}
                    >
                      {workerLabel}
                    </span>
                  ) : null}
                </span>
                <span className="group-member-role">{roleLine}</span>
                {member.sessionId !== undefined && member.sessionId !== '' ? (
                  <span
                    className="group-member-seat"
                    data-group-seat={member.sessionId}
                    title={member.sessionId}
                  >
                    seat · {member.sessionId}
                  </span>
                ) : null}
              </span>
              <span
                className="group-presence-dot"
                data-tone={memberPresenceTone(member.presence) ?? undefined}
                title={t(presence)}
                aria-label={t(presence)}
                role="img"
              />
            </button>
          )
        })}
      </div>
      <div className="group-side-footer">
        <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={onManageMembers}>
          {t('Add or remove members')}
        </Button>
        <div className="group-side-note">
          {t('Mention a bot in a post to wake it. Bots can @ each other to hand off work, and a remote member answers from its own computer.')}
        </div>
      </div>
      <Menu
        open={menu !== null && menuMember !== undefined}
        anchor={menu?.anchor ?? null}
        items={menuMember === undefined ? [] : menuItemsFor(menuMember)}
        onClose={() => setMenu(null)}
        ariaLabel={t('Member actions')}
      />
    </div>
  )
}
