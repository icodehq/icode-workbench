import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import {
  ArrowDown,
  ArrowUp,
  Folder,
  Users,
} from '@shared/ui/icons'
import {
  CopyIcon,
  NewFolderIcon,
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
import {
  applyFolderDrop,
  createFolder,
  deleteFolder,
  folderAggregate,
  folderContainingGroupId,
  folderContainingKey,
  folderIdFromSlot,
  folderSlot,
  groupRoomKey,
  isFolderSlot,
  moveFolderUpDown,
  moveKeyToFolder,
  moveKeyUpDown,
  reconcileLayout,
  renameFolder,
  setFolderFolded,
  setFolderIcon,
  setFolderMembers,
  type BotFolder,
  type BotFolderDragSource,
  type BotFolderDropTarget,
  type BotFolderLayout,
  type FolderAggregate,
} from './bot-folders'
import type { WorkbenchLayoutOp } from '@shared/client/types/workbench-layout'
import {
  opForCreateFolder,
  opForDeleteFolder,
  opForDrop,
  opForFolderUpDown,
  opForKeyUpDown,
  opForMoveKeyToFolder,
  opForRenameFolder,
  opForSetFolderIcon,
  opForSetFolderMembers,
} from './bot-folder-ops'
import { useBotFolders } from './use-bot-folders'
import { useBotFolderDrag } from './use-bot-folder-drag'
import { BotFolderRow, dropHintStyle } from './BotFolderRow'
import {
  BotFolderDialog,
  folderDialogItems,
  type BotFolderDialogState,
} from './BotFolderDialog'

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

type SidebarMenu =
  | { kind: 'bot'; id: string; anchor: MenuAnchor }
  | { kind: 'group'; id: string; anchor: MenuAnchor }
  | { kind: 'folder'; id: string; anchor: MenuAnchor }

function offlineStatus(): BotStatus {
  return {
    activity: 'stopped',
    dotTone: null,
    labelKey: 'Offline',
  }
}

function newFolderId(layout: BotFolderLayout): string {
  const existing = new Set(layout.folders.map((folder) => folder.id))
  for (;;) {
    const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12)
    const id = `fld_${random}`
    if (!existing.has(id)) return id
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
  const [menu, setMenu] = useState<SidebarMenu | null>(null)
  const [newMenuAnchor, setNewMenuAnchor] = useState<MenuAnchor | null>(null)
  const [pending, setPending] = useState<{ sessionId: string; action: 'stop' | 'resume' } | null>(null)
  const [stoppingGroupId, setStoppingGroupId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [folderDialog, setFolderDialog] = useState<BotFolderDialogState | null>(null)

  const knownKeys = useMemo(() => [
    ...entries.map((entry) => entry.key),
    ...groups.map((group) => groupRoomKey(group)),
  ], [entries, groups])
  const {
    layout: storedLayout,
    update: updateFolders,
    syncError: foldersSyncError,
    dismissSyncError,
    retrySync: retryFoldersSync,
  } = useBotFolders(knownKeys)
  const layout = useMemo(() => reconcileLayout(storedLayout, knownKeys), [storedLayout, knownKeys])

  const entryByKey = useMemo(() => new Map(entries.map((entry) => [entry.key, entry])), [entries])
  const groupByKey = useMemo(
    () => new Map(groups.map((group) => [groupRoomKey(group), group])),
    [groups],
  )
  const isKnownKey = useCallback(
    (key: string) => entryByKey.has(key) || groupByKey.has(key),
    [entryByKey, groupByKey],
  )
  const dialogItems = useMemo(() => folderDialogItems(entries, groups), [entries, groups])

  const updateLayout = useCallback((
    mutator: (current: BotFolderLayout) => BotFolderLayout,
    op?: WorkbenchLayoutOp,
    tempFolderId?: string,
  ) => {
    updateFolders((current) => {
      const base = reconcileLayout(current, knownKeys)
      return mutator(base)
    }, op === undefined ? undefined : {
      op,
      ...(tempFolderId !== undefined ? { tempFolderId } : {}),
    })
  }, [knownKeys, updateFolders])

  const onDropLayout = useCallback((source: BotFolderDragSource, target: BotFolderDropTarget) => {
    const op = opForDrop(layout, source, target)
    updateFolders((current) => {
      const base = reconcileLayout(current, knownKeys)
      return applyFolderDrop(base, source, target) ?? current
    }, op === null ? undefined : { op })
  }, [knownKeys, layout, updateFolders])
  const drag = useBotFolderDrag(layout, onDropLayout)

  const menuEntry = menu === null || menu.kind !== 'bot'
    ? undefined
    : entries.find((entry) => entry.key === menu.id)
  const menuGroup = menu === null || menu.kind !== 'group'
    ? undefined
    : groups.find((group) => group.id === menu.id)
  const menuFolder = menu === null || menu.kind !== 'folder'
    ? undefined
    : layout.folders.find((folder) => folder.id === menu.id)

  const handledSelection = useRef<string | null>(null)

  useEffect(() => {
    const parts: string[] = []
    const targets: BotFolder[] = []
    if (selectedKey !== null) {
      parts.push(`key:${selectedKey}`)
      const folder = folderContainingKey(layout, selectedKey)
      if (folder !== undefined) targets.push(folder)
    }
    if (selectedGroupId !== null) {
      parts.push(`group:${selectedGroupId}`)
      const folder = folderContainingGroupId(layout, selectedGroupId)
      if (folder !== undefined) targets.push(folder)
    }
    const signature = parts.length === 0 ? null : parts.join('|')
    if (signature === null) {
      handledSelection.current = null
      return
    }
    if (handledSelection.current === signature) return
    handledSelection.current = signature
    const folded = targets.filter((folder) => folder.folded)
    if (folded.length === 0) return
    updateFolders((current) => {
      let next = reconcileLayout(current, knownKeys)
      for (const folder of folded) next = setFolderFolded(next, folder.id, false)
      return next === current ? current : next
    })
  }, [knownKeys, layout, selectedGroupId, selectedKey, updateFolders])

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

  function visibleRootEntries(): string[] {
    return layout.root.filter((entry) => (
      isFolderSlot(entry)
        ? layout.folders.some((folder) => folderSlot(folder.id) === entry)
        : isKnownKey(entry)
    ))
  }

  function keyMoveFlags(key: string): { canUp: boolean; canDown: boolean } {
    const folder = folderContainingKey(layout, key)
    if (folder !== undefined) {
      const visible = folder.keys.filter(isKnownKey)
      const index = visible.indexOf(key)
      return { canUp: index > 0, canDown: index !== -1 && index < visible.length - 1 }
    }
    const visible = visibleRootEntries()
    const index = visible.indexOf(key)
    return { canUp: index > 0, canDown: index !== -1 && index < visible.length - 1 }
  }

  function folderMoveFlags(folderId: string): { canUp: boolean; canDown: boolean } {
    const visible = visibleRootEntries()
    const index = visible.indexOf(folderSlot(folderId))
    return { canUp: index > 0, canDown: index !== -1 && index < visible.length - 1 }
  }

  function moveKeyBy(key: string, direction: -1 | 1): void {
    const op = opForKeyUpDown(layout, key, direction, isKnownKey)
    updateLayout((current) => moveKeyUpDown(current, key, direction, isKnownKey), op ?? undefined)
  }

  function moveFolderBy(folderId: string, direction: -1 | 1): void {
    const op = opForFolderUpDown(layout, folderId, direction, isKnownKey)
    updateLayout((current) => moveFolderUpDown(current, folderId, direction, isKnownKey), op ?? undefined)
  }

  function menuItemsFor(entry: BotEntry): MenuItem[] {
    const flags = keyMoveFlags(entry.key)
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
        key: 'move-up',
        label: t('Move up'),
        icon: <ArrowUp className="h-3.5 w-3.5" />,
        separatorBefore: true,
        disabled: !flags.canUp,
        onSelect: () => moveKeyBy(entry.key, -1),
      },
      {
        key: 'move-down',
        label: t('Move down'),
        icon: <ArrowDown className="h-3.5 w-3.5" />,
        disabled: !flags.canDown,
        onSelect: () => moveKeyBy(entry.key, 1),
      },
      {
        key: 'move-to-folder',
        label: t('Move to folder…'),
        icon: <Folder className="h-3.5 w-3.5" />,
        onSelect: () => setFolderDialog({ kind: 'move', key: entry.key }),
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
    return entry.host.online ? deriveBotStatus(entry.chats) : offlineStatus()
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
    const key = groupRoomKey(group)
    const flags = keyMoveFlags(key)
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
        key: 'move-up',
        label: t('Move up'),
        icon: <ArrowUp className="h-3.5 w-3.5" />,
        separatorBefore: true,
        disabled: !flags.canUp,
        onSelect: () => moveKeyBy(key, -1),
      },
      {
        key: 'move-down',
        label: t('Move down'),
        icon: <ArrowDown className="h-3.5 w-3.5" />,
        disabled: !flags.canDown,
        onSelect: () => moveKeyBy(key, 1),
      },
      {
        key: 'move-to-folder',
        label: t('Move to folder…'),
        icon: <Folder className="h-3.5 w-3.5" />,
        onSelect: () => setFolderDialog({ kind: 'move', key }),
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

  function folderMenuItemsFor(folder: BotFolder): MenuItem[] {
    const flags = folderMoveFlags(folder.id)
    return [
      {
        key: 'members',
        label: t('Add bots or group chats…'),
        icon: <Users className="h-3.5 w-3.5" />,
        onSelect: () => setFolderDialog({ kind: 'members', folderId: folder.id }),
      },
      {
        key: 'rename',
        label: t('Rename folder…'),
        icon: <PencilIcon />,
        onSelect: () => setFolderDialog({ kind: 'rename', folderId: folder.id }),
      },
      {
        key: 'icon',
        label: t('Change icon…'),
        icon: <Folder className="h-3.5 w-3.5" />,
        onSelect: () => setFolderDialog({ kind: 'icon', folderId: folder.id }),
      },
      {
        key: 'move-up',
        label: t('Move up'),
        icon: <ArrowUp className="h-3.5 w-3.5" />,
        separatorBefore: true,
        disabled: !flags.canUp,
        onSelect: () => moveFolderBy(folder.id, -1),
      },
      {
        key: 'move-down',
        label: t('Move down'),
        icon: <ArrowDown className="h-3.5 w-3.5" />,
        disabled: !flags.canDown,
        onSelect: () => moveFolderBy(folder.id, 1),
      },
      {
        key: 'delete',
        label: t('Delete folder…'),
        icon: <RemoveIcon />,
        danger: true,
        separatorBefore: true,
        onSelect: () => setFolderDialog({ kind: 'delete', folderId: folder.id }),
      },
    ]
  }

  function aggregateFor(folder: BotFolder): FolderAggregate | null {
    const activities: string[] = []
    for (const key of folder.keys) {
      const entry = entryByKey.get(key)
      if (entry !== undefined) {
        activities.push(statusFor(entry).activity)
        continue
      }
      const group = groupByKey.get(key)
      if (group !== undefined) activities.push(deriveGroupRoomStatus(group).activity)
    }
    return folderAggregate(activities)
  }

  function needsCountLabel(count: number): string {
    return count === 1 ? t('1 needs you') : t('{count} need you', { count })
  }

  function renderNeedsBadge(count: number) {
    if (count <= 0) return null
    const label = needsCountLabel(count)
    return (
      <span
        className="bot-needs-badge"
        data-needs-badge=""
        role="img"
        aria-label={label}
        title={label}
      >
        <span aria-hidden="true">{count > 999 ? '999+' : count}</span>
      </span>
    )
  }

  function renderBotRow(entry: BotEntry, inFolder: boolean) {
    const offline = !entry.host.online
    const status = offline ? offlineStatus() : deriveBotStatus(entry.chats)
    const label = t(status.labelKey)
    const selected = entry.key === selectedKey
    const rowKey = entry.key
    const dragging = drag.isDraggingRow(rowKey)
    const dropHint = drag.rowDropHint(rowKey)
    const activity = offline ? 'offline' : status.activity
    const showStatusBadge = activity === 'needs' || activity === 'working' || activity === 'offline'
    const needsCount = !offline && status.activity === 'needs' ? 1 : 0
    const role = entry.bot.role.trim()
    const meta = role !== '' ? `${role} · ${entry.host.name}` : entry.host.name
    return (
      <button
        key={rowKey}
        type="button"
        className={`bot-row ${dragging ? 'opacity-50' : ''}`}
        data-row-key={rowKey}
        data-activity={activity}
        data-folder-member={inFolder ? 'true' : undefined}
        data-selected={selected}
        data-drop-hint={dropHint ?? undefined}
        style={dropHintStyle(dropHint)}
        draggable
        aria-current={selected ? 'true' : undefined}
        aria-label={t('{name}, {status}', { name: entry.bot.name, status: label })}
        title={meta}
        onClick={() => onSelectBot(entry)}
        onDragStart={(event) => drag.beginDrag(event, { kind: 'key', key: rowKey })}
        onDragEnd={drag.endDrag}
        onDragOver={(event) => drag.rowDragOver(event, rowKey)}
        onDragLeave={drag.rowDragLeave}
        onDrop={(event) => drag.rowDrop(event, rowKey)}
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
        <span className="bot-row-avatar-slot">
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
          {showStatusBadge ? (
            <span
              className="bot-avatar-status"
              data-avatar-status=""
              data-activity={activity}
              role="img"
              aria-label={label}
              title={label}
            />
          ) : null}
        </span>
        <span className="bot-row-body">
          <span className="bot-row-top">
            <span className="bot-row-name" title={entry.bot.name}>{entry.bot.name}</span>
            {renderNeedsBadge(needsCount)}
          </span>
          <span className="bot-row-meta" title={meta}>{meta}</span>
        </span>
      </button>
    )
  }

  function renderGroupRow(group: BotGroupSummary, inFolder: boolean) {
    const status = deriveGroupRoomStatus(group)
    const label = groupRoomStatusLabel(status, t)
    const selected = group.id === selectedGroupId
    const rowKey = groupRoomKey(group)
    const memberNames = group.members.map((member) => member.name).join(', ')
    const dragging = drag.isDraggingRow(rowKey)
    const dropHint = drag.rowDropHint(rowKey)
    const showStatusBadge = status.activity === 'needs'
      || status.activity === 'working'
      || status.activity === 'offline'
    const needsCount = status.activity === 'needs' ? group.needsYouCount : 0
    const memberCount = group.members.length
    const memberLabel = memberCount === 1
      ? t('1 member')
      : t('{count} members', { count: memberCount })
    const meta = memberCount > 0
      ? `${memberLabel} · ${group.hostName}`
      : group.hostName
    return (
      <button
        key={rowKey}
        type="button"
        className={`bot-row group ${dragging ? 'opacity-50' : ''}`}
        data-row-key={rowKey}
        data-activity={status.activity}
        data-folder-member={inFolder ? 'true' : undefined}
        data-selected={selected}
        data-drop-hint={dropHint ?? undefined}
        style={dropHintStyle(dropHint)}
        draggable
        aria-current={selected ? 'true' : undefined}
        aria-label={t('{name}, {status}', { name: group.name, status: label })}
        title={memberNames !== '' ? `${t('Group chat')} · ${memberNames}` : t('Group chat')}
        onClick={() => onSelectGroup(group)}
        onDragStart={(event) => drag.beginDrag(event, { kind: 'key', key: rowKey })}
        onDragEnd={drag.endDrag}
        onDragOver={(event) => drag.rowDragOver(event, rowKey)}
        onDragLeave={drag.rowDragLeave}
        onDrop={(event) => drag.rowDrop(event, rowKey)}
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
        <span className="bot-row-avatar-slot">
          <BotGroupFaces members={group.members} />
          {showStatusBadge ? (
            <span
              className="bot-avatar-status"
              data-avatar-status=""
              data-activity={status.activity}
              role="img"
              aria-label={label}
              title={label}
            />
          ) : null}
        </span>
        <span className="bot-row-body">
          <span className="bot-row-top">
            <span className="bot-row-name" title={group.name}>{group.name}</span>
            {renderNeedsBadge(needsCount)}
          </span>
          <span className="bot-row-meta" title={meta}>{meta}</span>
        </span>
      </button>
    )
  }

  function renderKnownRow(key: string, inFolder: boolean) {
    const entry = entryByKey.get(key)
    if (entry !== undefined) return renderBotRow(entry, inFolder)
    const group = groupByKey.get(key)
    if (group !== undefined) return renderGroupRow(group, inFolder)
    return null
  }

  function renderFolder(folder: BotFolder) {
    const aggregate = aggregateFor(folder)
    const knownMemberCount = folder.keys.filter(isKnownKey).length
    return (
      <div
        key={folderSlot(folder.id)}
        className="flex flex-col gap-0.5"
        data-folder-block={folder.id}
      >
        <BotFolderRow
          folder={folder}
          aggregate={aggregate}
          drag={drag}
          onToggle={() => {
            updateLayout((current) => setFolderFolded(current, folder.id, !folder.folded))
          }}
          onOpenMenu={(anchor) => setMenu({ kind: 'folder', id: folder.id, anchor })}
        />
        {!folder.folded ? (
          <div className="bot-folder-members" data-folder-members={folder.id}>
            {folder.keys.filter(isKnownKey).map((key) => renderKnownRow(key, true))}
            {knownMemberCount === 0 ? (
              <div className="bot-folder-empty" data-folder-empty={folder.id}>
                {t('No bots or group chats')}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  function renderRootEntry(entry: string) {
    if (isFolderSlot(entry)) {
      const folder = layout.folders.find((candidate) => candidate.id === folderIdFromSlot(entry))
      return folder === undefined ? null : renderFolder(folder)
    }
    return renderKnownRow(entry, false)
  }

  function handleCreateFolder(input: { name: string; icon?: string; keys: string[] }): void {
    const tempFolderId = newFolderId(layout)
    updateLayout((current) => createFolder(current, {
      id: tempFolderId,
      name: input.name,
      icon: input.icon,
      keys: input.keys,
    }), opForCreateFolder(input), tempFolderId)
    setFolderDialog(null)
  }

  function handleRenameFolder(folderId: string, name: string): void {
    updateLayout(
      (current) => renameFolder(current, folderId, name),
      opForRenameFolder(folderId, name),
    )
    setFolderDialog(null)
  }

  function handleSetFolderIcon(folderId: string, icon: string | undefined): void {
    updateLayout(
      (current) => setFolderIcon(current, folderId, icon),
      opForSetFolderIcon(folderId, icon),
    )
    setFolderDialog(null)
  }

  function handleSetFolderMembers(folderId: string, keys: string[]): void {
    updateLayout(
      (current) => setFolderMembers(current, folderId, keys),
      opForSetFolderMembers(folderId, keys),
    )
    setFolderDialog(null)
  }

  function handleDeleteFolder(folderId: string): void {
    updateLayout((current) => deleteFolder(current, folderId), opForDeleteFolder(folderId))
    setFolderDialog(null)
  }

  function handleMoveKey(key: string, folderId: string | null): void {
    const op = opForMoveKeyToFolder(layout, key, folderId)
    updateLayout(
      (current) => moveKeyToFolder(current, key, folderId),
      op ?? undefined,
    )
    setFolderDialog(null)
  }

  const menuOpen = menu !== null && (
    (menu.kind === 'bot' && menuEntry !== undefined) ||
    (menu.kind === 'group' && menuGroup !== undefined) ||
    (menu.kind === 'folder' && menuFolder !== undefined)
  )
  const menuItems = menu === null
    ? []
    : menu.kind === 'bot'
      ? menuEntry === undefined ? [] : menuItemsFor(menuEntry)
      : menu.kind === 'group'
        ? menuGroup === undefined ? [] : groupMenuItemsFor(menuGroup)
        : menuFolder === undefined ? [] : folderMenuItemsFor(menuFolder)

  const hasRows = entries.length > 0 || groups.length > 0 || layout.folders.length > 0
  const newMenuItems: MenuItem[] = [
    {
      key: 'new-bot',
      label: t('New bot'),
      icon: <PlusIcon className="h-3.5 w-3.5" />,
      onSelect: onNewBot,
    },
    {
      key: 'new-group',
      label: t('New group chat'),
      icon: <Users className="h-3.5 w-3.5" />,
      onSelect: onNewGroup,
    },
    {
      key: 'new-folder',
      label: t('New folder'),
      icon: <NewFolderIcon className="h-3.5 w-3.5" />,
      onSelect: () => setFolderDialog({ kind: 'create' }),
    },
  ]

  return (
    <section aria-label={t('Bots')} className="flex min-h-0 flex-col">
      <div
        className="ic-sidebar-section-header workbench-sticky sticky top-0 z-10 flex shrink-0 items-center justify-between px-2"
        data-bots-root-drop="end"
        data-root-drop-active={drag.rootEndActive ? 'true' : undefined}
        style={drag.rootEndActive ? { boxShadow: 'inset 0 -2px 0 var(--ic-accent)' } : undefined}
        onDragOver={drag.rootEndDragOver}
        onDragLeave={drag.rootEndDragLeave}
        onDrop={drag.rootEndDrop}
      >
        <span className="ic-sidebar-title">
          {t('Bots')}
        </span>
        <button
          type="button"
          aria-label={t('New bot, group chat or folder')}
          title={t('New bot, group chat or folder')}
          aria-haspopup="menu"
          aria-expanded={newMenuAnchor !== null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            setNewMenuAnchor({
              x: Math.max(8, rect.right - 208),
              y: rect.bottom + 4,
              element: event.currentTarget,
            })
          }}
          className="ic-sidebar-icon-button"
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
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
      {foldersSyncError !== null ? (
        <div className="px-1 pb-1">
          <Alert
            type="error"
            showIcon
            closable
            message={t(foldersSyncError)}
            action={<Button size="sm" variant="ghost" onClick={retryFoldersSync}>{t('Retry')}</Button>}
            onClose={dismissSyncError}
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
      {loading && !hasRows ? (
        <div className="space-y-1 px-1 py-1" aria-label={t('Loading bots')}>
          {[0, 1].map((row) => (
            <div key={row} className="h-11 animate-pulse rounded-[8px] bg-panel-raised/60 motion-reduce:animate-none" />
          ))}
        </div>
      ) : !hasRows ? (
        <div className="bot-sidebar-empty">
          {t('No bots yet')}
        </div>
      ) : (
        <div
          className="flex flex-col gap-0.5 px-1 pb-1"
          onDragOver={(event) => {
            if (event.target !== event.currentTarget) return
            drag.rootEndDragOver(event)
          }}
          onDragLeave={drag.rootEndDragLeave}
          onDrop={(event) => {
            if (event.target !== event.currentTarget) return
            drag.rootEndDrop(event)
          }}
        >
          {layout.root.map((entry) => renderRootEntry(entry))}
          <div
            data-bots-root-drop="end"
            data-root-drop-active={drag.rootEndActive ? 'true' : undefined}
            className="min-h-8 flex-1 rounded"
            style={drag.rootEndActive ? { boxShadow: 'inset 0 2px 0 var(--ic-accent)' } : undefined}
            onDragOver={drag.rootEndDragOver}
            onDragLeave={drag.rootEndDragLeave}
            onDrop={drag.rootEndDrop}
          />
        </div>
      )}
      <Menu
        open={newMenuAnchor !== null}
        anchor={newMenuAnchor}
        items={newMenuItems}
        onClose={() => setNewMenuAnchor(null)}
        ariaLabel={t('New bot, group chat or folder')}
      />
      <Menu
        open={menuOpen}
        anchor={menu?.anchor ?? null}
        items={menuItems}
        onClose={() => setMenu(null)}
        ariaLabel={
          menu?.kind === 'folder'
            ? t('Folder actions')
            : menu?.kind === 'group'
              ? t('Group actions')
              : t('Bot actions')
        }
      />
      <BotFolderDialog
        state={folderDialog}
        layout={layout}
        items={dialogItems}
        onClose={() => setFolderDialog(null)}
        onCreate={handleCreateFolder}
        onRename={handleRenameFolder}
        onSetIcon={handleSetFolderIcon}
        onSetMembers={handleSetFolderMembers}
        onDelete={handleDeleteFolder}
        onMoveKey={handleMoveKey}
      />
    </section>
  )
}
