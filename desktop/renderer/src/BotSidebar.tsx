import { useState } from 'react'
import { Alert, Button, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import {
  botHomeAction,
  deriveBotStatus,
  findHomeChat,
  type BotStatus,
} from '@shared/bot/bot-status'
import { deriveGroupRoomStatus, groupRoomStatusLabel } from '@shared/bot/group-status'
import type { BotGroupSummary } from '@shared/client/types/group'
import { describeSessionActionError, runSessionLifecycle } from '@shared/session/session-lifecycle'
import type { Session } from '@shared/client/types/session'
import { Users } from '@shared/ui/icons'
import {
  CopyIcon,
  PencilIcon,
  PlusIcon,
  RemoveIcon,
  ResumeIcon,
  SessionIcon,
  StopIcon,
} from '@shared/workbench/icons'
import { GearIcon } from './components/GearIcon'
import { useT } from './i18n'
import type { BotEntry } from './use-bot-directory'
import { describeGroupError } from './group/form'

export interface BotSidebarProps {
  entries: BotEntry[]
  loading: boolean
  error: string | null
  selectedKey: string | null
  onRetry: () => void
  onSelectBot: (entry: BotEntry) => void
  onOpenSettings: (entry: BotEntry) => void
  onNewBot: () => void
  onRequestDelete: (entry: BotEntry) => void
  onSessionUpdated: (hostId: string, botId: string, session: Session) => void
  groups: BotGroupSummary[]
  selectedGroupId: string | null
  onSelectGroup: (group: BotGroupSummary) => void
  onRenameGroup: (group: BotGroupSummary) => void
  onManageGroupMembers: (group: BotGroupSummary) => void
  onStopGroup: (group: BotGroupSummary) => Promise<void>
  onRequestDeleteGroup: (group: BotGroupSummary) => void
  onNewGroup: () => void
}

function offlineStatus(): BotStatus {
  return {
    activity: 'stopped',
    dotTone: null,
    labelKey: 'Offline',
  }
}

export function BotSidebar({
  entries,
  loading,
  error,
  selectedKey,
  onRetry,
  onSelectBot,
  onOpenSettings,
  onNewBot,
  onRequestDelete,
  onSessionUpdated,
  groups,
  selectedGroupId,
  onSelectGroup,
  onRenameGroup,
  onManageGroupMembers,
  onStopGroup,
  onRequestDeleteGroup,
  onNewGroup,
}: BotSidebarProps) {
  const t = useT()
  const [menu, setMenu] = useState<{ kind: 'bot' | 'group'; id: string; anchor: MenuAnchor } | null>(null)
  const [pending, setPending] = useState<{ sessionId: string; action: 'stop' | 'resume' } | null>(null)
  const [stoppingGroupId, setStoppingGroupId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const menuEntry = menu === null || menu.kind !== 'bot'
    ? undefined
    : entries.find((entry) => entry.key === menu.id)
  const menuGroup = menu === null || menu.kind !== 'group'
    ? undefined
    : groups.find((group) => group.id === menu.id)

  async function runHomeLifecycle(entry: BotEntry, action: 'stop' | 'resume'): Promise<void> {
    const home = findHomeChat(entry.chats)
    if (home === undefined || pending !== null) return
    setPending({ sessionId: home.id, action })
    setActionError(null)
    setNotice(null)
    try {
      const result = await runSessionLifecycle(action, entry.host.id, home.id)
      onSessionUpdated(entry.host.id, entry.bot.id, result.session)
      if (result.warnings !== null && result.warnings.length > 0) {
        setNotice(result.warnings.join(' · '))
      }
    } catch (cause) {
      setActionError(describeSessionActionError(action, entry.bot.name, cause, t))
    } finally {
      setPending(null)
    }
  }

  async function copyWorkspacePath(entry: BotEntry): Promise<void> {
    try {
      if (navigator.clipboard === undefined || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable')
      }
      await navigator.clipboard.writeText(entry.bot.workspacePath)
      setActionError(null)
      setNotice(t('Workspace path copied.'))
    } catch {
      setNotice(null)
      setActionError(t('Could not copy to the clipboard.'))
    }
  }

  function menuItemsFor(entry: BotEntry): MenuItem[] {
    const items: MenuItem[] = [
      {
        key: 'open',
        label: t('Open chat'),
        icon: <SessionIcon className="h-3.5 w-3.5" />,
        onSelect: () => onSelectBot(entry),
      },
    ]
    if (entry.host.online) {
      const action = botHomeAction(entry.chats)
      const home = findHomeChat(entry.chats)
      const busy = pending !== null && (home === undefined || pending.sessionId === home.id)
      if (action === 'stop') {
        items.push({
          key: 'stop',
          label: t('Stop'),
          icon: <StopIcon />,
          disabled: busy,
          onSelect: () => { void runHomeLifecycle(entry, 'stop') },
        })
      } else if (action === 'resume') {
        items.push({
          key: 'resume',
          label: t('Resume'),
          icon: <ResumeIcon />,
          disabled: busy,
          onSelect: () => { void runHomeLifecycle(entry, 'resume') },
        })
      }
    }
    items.push(
      {
        key: 'settings',
        label: t('Bot settings'),
        icon: <GearIcon className="h-3.5 w-3.5" />,
        onSelect: () => onOpenSettings(entry),
      },
      {
        key: 'copy-path',
        label: t('Copy workspace path'),
        icon: <CopyIcon />,
        onSelect: () => { void copyWorkspacePath(entry) },
      },
      {
        key: 'delete',
        label: t('Delete bot…'),
        icon: <RemoveIcon />,
        danger: true,
        separatorBefore: true,
        onSelect: () => onRequestDelete(entry),
      },
    )
    return items
  }

  function openMenu(entry: BotEntry, anchor: MenuAnchor): void {
    setMenu({ kind: 'bot', id: entry.key, anchor })
  }

  function openGroupMenu(group: BotGroupSummary, anchor: MenuAnchor): void {
    setMenu({ kind: 'group', id: group.id, anchor })
  }

  function statusFor(entry: BotEntry): BotStatus {
    return entry.host.online ? deriveBotStatus(entry.chats, entry.workers) : offlineStatus()
  }

  async function stopGroup(group: BotGroupSummary): Promise<void> {
    if (stoppingGroupId !== null) return
    setStoppingGroupId(group.id)
    setActionError(null)
    setNotice(null)
    try {
      await onStopGroup(group)
      setNotice(t('Stopped {room}', { room: group.name }))
    } catch (cause) {
      setActionError(describeGroupError(cause, t('The room could not be stopped.'), t))
    } finally {
      setStoppingGroupId(null)
    }
  }

  function groupMenuItemsFor(group: BotGroupSummary): MenuItem[] {
    return [
      {
        key: 'rename',
        label: t('Rename…'),
        icon: <PencilIcon />,
        onSelect: () => onRenameGroup(group),
      },
      {
        key: 'members',
        label: t('Manage members…'),
        icon: <Users className="h-3.5 w-3.5" />,
        onSelect: () => onManageGroupMembers(group),
      },
      {
        key: 'stop',
        label: t('Stop room'),
        icon: <StopIcon />,
        separatorBefore: true,
        disabled: group.stopped || stoppingGroupId !== null,
        onSelect: () => { void stopGroup(group) },
      },
      {
        key: 'delete',
        label: t('Delete group…'),
        icon: <RemoveIcon />,
        danger: true,
        separatorBefore: true,
        onSelect: () => onRequestDeleteGroup(group),
      },
    ]
  }

  return (
    <section aria-label={t('Bots')} className="flex min-h-0 flex-col">
      <div className="workbench-sticky sticky top-0 z-10 flex h-8 shrink-0 items-center justify-between px-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
          {t('Bots')}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label={t('New group chat')}
            title={t('New group chat')}
            onClick={onNewGroup}
            className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <Users className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={t('New bot')}
            title={t('New bot')}
            onClick={onNewBot}
            className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <PlusIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {error !== null ? (
        <div className="px-1 pb-1">
          <Alert
            type="error"
            showIcon
            message={error}
            action={<Button size="sm" variant="ghost" onClick={onRetry}>{t('Retry')}</Button>}
          />
        </div>
      ) : null}
      {actionError !== null ? (
        <div className="px-1 pb-1">
          <Alert
            type="error"
            showIcon
            closable
            message={actionError}
            onClose={() => setActionError(null)}
          />
        </div>
      ) : null}
      {notice !== null ? (
        <div className="px-1 pb-1">
          <Alert
            type="info"
            showIcon
            closable
            message={notice}
            onClose={() => setNotice(null)}
          />
        </div>
      ) : null}
      {loading && entries.length === 0 && groups.length === 0 ? (
        <div className="space-y-1 px-1 py-1" aria-label={t('Loading bots')}>
          {[0, 1].map((row) => (
            <div key={row} className="h-9 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
          ))}
        </div>
      ) : entries.length === 0 && groups.length === 0 ? (
        <div className="bot-sidebar-empty">
          {t('No bots yet')}
        </div>
      ) : (
        <div className="flex flex-col gap-0.5 px-1 pb-1">
          {entries.map((entry) => {
            const status = statusFor(entry)
            const label = t(status.labelKey)
            const selected = entry.key === selectedKey
            return (
              <button
                key={entry.key}
                type="button"
                className="bot-row"
                data-selected={selected}
                aria-current={selected ? 'true' : undefined}
                aria-label={t('{name}, {status}', { name: entry.bot.name, status: label })}
                title={`${entry.bot.role !== '' ? `${entry.bot.role} · ` : ''}${entry.host.name}`}
                onClick={() => onSelectBot(entry)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  openMenu(entry, {
                    x: event.clientX,
                    y: event.clientY,
                    element: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  openMenu(entry, {
                    x: rect.left + 12,
                    y: rect.bottom,
                    element: event.currentTarget,
                  })
                }}
              >
                <BotAvatar
                  sprite={entry.bot.avatarSprite}
                  accent={entry.bot.avatarAccent}
                  shape={entry.bot.avatarShape}
                  color={entry.bot.avatarColor}
                  name={entry.bot.name}
                  role={entry.bot.role}
                  seed={entry.bot.id}
                  variant="compact"
                  className="bot-row-avatar"
                />
                <span className="bot-row-name">{entry.bot.name}</span>
                <span className="bot-state-row" data-activity={status.activity}>
                  <span className="bot-dot" data-tone={status.dotTone ?? undefined} aria-hidden="true" />
                  {label}
                </span>
              </button>
            )
          })}
          {groups.map((group) => {
            const status = deriveGroupRoomStatus(group)
            const label = groupRoomStatusLabel(status, t)
            const selected = group.id === selectedGroupId
            const memberNames = group.members.map((member) => member.name).join(', ')
            return (
              <button
                key={`group:${group.id}`}
                type="button"
                className="bot-row group"
                data-selected={selected}
                aria-current={selected ? 'true' : undefined}
                aria-label={t('{name}, {status}', { name: group.name, status: label })}
                title={memberNames !== '' ? `${t('Group chat')} · ${memberNames}` : t('Group chat')}
                onClick={() => onSelectGroup(group)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  openGroupMenu(group, {
                    x: event.clientX,
                    y: event.clientY,
                    element: event.currentTarget,
                  })
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  openGroupMenu(group, {
                    x: rect.left + 12,
                    y: rect.bottom,
                    element: event.currentTarget,
                  })
                }}
              >
                <BotGroupFaces members={group.members} />
                <span className="bot-row-name">{group.name}</span>
                <span className="bot-state-row" data-activity={status.activity}>
                  <span className="bot-dot" data-tone={status.dotTone ?? undefined} aria-hidden="true" />
                  {label}
                </span>
              </button>
            )
          })}
        </div>
      )}
      <Menu
        open={menu !== null && (
          (menu.kind === 'bot' && menuEntry !== undefined) ||
          (menu.kind === 'group' && menuGroup !== undefined)
        )}
        anchor={menu?.anchor ?? null}
        items={menu === null
          ? []
          : menu.kind === 'bot'
            ? menuEntry === undefined ? [] : menuItemsFor(menuEntry)
            : menuGroup === undefined ? [] : groupMenuItemsFor(menuGroup)}
        onClose={() => setMenu(null)}
        ariaLabel={menu?.kind === 'group' ? t('Group actions') : t('Bot actions')}
      />
    </section>
  )
}
