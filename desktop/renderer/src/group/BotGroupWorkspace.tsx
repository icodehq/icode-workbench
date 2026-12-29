import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createGroupFileSource, createGroupMemberFileSource, getBotGroup, removeBotGroupMember, respondBotGroupRequest, retryBotGroupTurn, stopBotGroup, createBotGroupPost, updateBotGroup } from '@shared/client/api/groups'
import { stopBotWorker } from '@shared/client/api/workers'
import { ApiError } from '@shared/client/api/client'
import { normalizeBotWorkspacePath } from '@shared/bot/bot-files'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import {
  groupBadgeStatus,
  groupRoomStatusLabel,
  groupSnapshotRoomStatus,
} from '@shared/bot/group-status'
import type { BotGroup, BotGroupMember, BotGroupReplyMode, BotGroupRespondInput, BotGroupTurn, BotGroupWorker } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { WorkspaceFileSource } from '@shared/client/types/files'
import { useNow } from '@shared/session/chat/use-now'
import { Alert, Badge, Button, Dialog, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { Ellipsis, Folder, Users } from '@shared/ui/icons'
import { ActivityIcon, PencilIcon, RemoveIcon, StopIcon } from '@shared/workbench/icons'
import { RightSidebar } from '@shared/workbench/RightSidebar'
import { BotFileViewer } from '../bot/BotFileViewer'
import { BotWorkspaceTabs, type BotWorkspaceFileTab } from '../BotWorkspaceTabs'
import { useT } from '../i18n'
import type { BotEntry } from '../use-bot-directory'
import type { ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import { BotGroupActivityPanel } from './BotGroupActivityPanel'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BotGroupFilesPanel } from './BotGroupFilesPanel'
import { BotGroupMembersDialog } from './BotGroupMembersDialog'
import { BotGroupMembersPanel } from './BotGroupMembersPanel'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'
import { BotGroupTranscript, type BotGroupOptimisticPost } from './BotGroupTranscript'
import { describeGroupError } from './form'
import { groupFileTabLabel } from './format'
import { BotGroupRoomComposer } from './group-composer-room'
import { takeOptimisticGroupAttachments } from './optimistic-attachments'
import { useGroupEvents } from './use-group-events'

type GroupFileTab =
  | { kind: 'group'; key: string; path: string }
  | {
      kind: 'member'
      key: string
      path: string
      memberId: string
      memberName: string
      hostId: string
      botId: string
    }

export interface BotGroupWorkspaceProps {
  groupId: string
  localHostId?: string | null
  entries: BotEntry[]
  hosts: Host[]
  onOpenBotChat: (member: BotGroupMember) => boolean
  onOpenWorker?: (worker: BotGroupWorker) => Promise<void> | void
  onGroupUpdated?: (group: BotGroup) => void
  onGroupsChanged?: () => void
  onRequestRename: (group: BotGroup) => void
  onRequestDelete: (group: BotGroup) => void
  onBackToWorkbench: () => void
  onRevealPath?: (absolutePath: string) => void
  openMembersSignal?: number
}

function isMissingGroupError(cause: unknown): boolean {
  return cause instanceof ApiError &&
    (cause.code === 'group_not_found' || cause.code === 'not_found' || cause.status === 404)
}

export function BotGroupWorkspace({
  groupId,
  localHostId = null,
  entries,
  hosts,
  onOpenBotChat,
  onOpenWorker,
  onGroupUpdated,
  onGroupsChanged,
  onRequestRename,
  onRequestDelete,
  onBackToWorkbench,
  onRevealPath,
  openMembersSignal = 0,
}: BotGroupWorkspaceProps) {
  const t = useT()
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [group, setGroup] = useState<BotGroup | null>(null)
  const [loadNonce, setLoadNonce] = useState(0)
  const [snapshotNonce, setSnapshotNonce] = useState(0)
  const [snapshotVersion, setSnapshotVersion] = useState(0)
  const [sidePanel, setSidePanel] = useState<'activity' | 'members' | 'files' | null>('activity')
  const [fileTabs, setFileTabs] = useState<{ open: GroupFileTab[]; activeKey: string | null }>({
    open: [],
    activeKey: null,
  })
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'info'; message: string } | null>(null)
  const [optimisticPosts, setOptimisticPosts] = useState<BotGroupOptimisticPost[]>([])
  const [retryingTurnId, setRetryingTurnId] = useState<string | null>(null)
  const [stoppingWorkerId, setStoppingWorkerId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [membersOpen, setMembersOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<BotGroupMember | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [headerMenu, setHeaderMenu] = useState<MenuAnchor | null>(null)

  const groupRef = useRef<BotGroup | null>(null)
  const fetchSeqRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const openMembersHandledRef = useRef(0)
  const onGroupUpdatedRef = useRef(onGroupUpdated)
  onGroupUpdatedRef.current = onGroupUpdated
  const onGroupsChangedRef = useRef(onGroupsChanged)
  onGroupsChangedRef.current = onGroupsChanged

  const showToast = useCallback((message: string): void => {
    setToast(message)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      if (toastTimerRef.current !== null) {
        toastTimerRef.current = null
        setToast(null)
      }
    }, 2600)
  }, [])

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
  }, [])

  const applyGroup = useCallback((next: BotGroup): void => {
    groupRef.current = next
    setGroup(next)
    setPhase('ready')
    setMissing(false)
    setLoadError(null)
    setSnapshotVersion((value) => value + 1)
    const activeMembers = new Set(next.members.map((member) => member.id))
    setFileTabs((current) => {
      const open = current.open.filter((tab) => tab.kind === 'group' || activeMembers.has(tab.memberId))
      const activeKey = current.activeKey !== null && open.some((tab) => tab.key === current.activeKey)
        ? current.activeKey
        : null
      if (open.length === current.open.length && activeKey === current.activeKey) return current
      return { open, activeKey }
    })
    onGroupUpdatedRef.current?.(next)
  }, [])

  // Reset per-room UI state whenever the selected room changes.
  useEffect(() => {
    groupRef.current = null
    setGroup(null)
    setPhase('loading')
    setMissing(false)
    setLoadError(null)
    setSidePanel('activity')
    setFileTabs({ open: [], activeKey: null })
    setFeedback(null)
    setOptimisticPosts([])
    setRetryingTurnId(null)
    setStoppingWorkerId(null)
    setToast(null)
    setMembersOpen(false)
    setRemoveTarget(null)
    setRemoveError(null)
    setHeaderMenu(null)
    setSnapshotVersion(0)
    openMembersHandledRef.current = 0
  }, [groupId])

  // Load/refresh the room snapshot.
  useEffect(() => {
    const request = ++fetchSeqRef.current
    let cancelled = false
    const firstLoad = groupRef.current === null || groupRef.current.id !== groupId
    if (firstLoad) {
      setPhase('loading')
      setLoadError(null)
    }
    getBotGroup(groupId).then(
      (result) => {
        if (cancelled || request !== fetchSeqRef.current) return
        applyGroup(result.group)
      },
      (cause: unknown) => {
        if (cancelled || request !== fetchSeqRef.current) return
        if (isMissingGroupError(cause)) {
          setMissing(true)
          setPhase('error')
          setLoadError(describeGroupError(cause, t('This group no longer exists.'), t))
          return
        }
        if (firstLoad) {
          setPhase('error')
          setLoadError(describeGroupError(cause, t('The room could not be loaded.'), t))
        } else {
          setFeedback({ tone: 'error', message: describeGroupError(cause, t('The room could not be refreshed.'), t) })
        }
      },
    )
    return () => { cancelled = true }
  }, [applyGroup, groupId, loadNonce, snapshotNonce, t])

  const eventsConnected = useGroupEvents({
    enabled: !missing,
    currentGroupId: groupId,
    onGroupChanged: (changedId) => {
      if (changedId === groupId) setSnapshotNonce((value) => value + 1)
    },
    onGroupsChanged: () => {
      onGroupsChangedRef.current?.()
    },
    onSync: () => {
      setSnapshotNonce((value) => value + 1)
      onGroupsChangedRef.current?.()
    },
  })

  // Fallback polling while the live socket is disconnected; a slower safety
  // poll while connected keeps host online/offline state fresh.
  useEffect(() => {
    if (missing) return
    const interval = eventsConnected ? 5000 : 2000
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setSnapshotNonce((value) => value + 1)
    }, interval)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') setSnapshotNonce((value) => value + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [eventsConnected, missing])

  useEffect(() => {
    if (openMembersSignal <= openMembersHandledRef.current || openMembersSignal <= 0) return
    if (group === null) return
    openMembersHandledRef.current = openMembersSignal
    setSidePanel('members')
    setMembersOpen(true)
  }, [group, openMembersSignal])

  const groupSource = useMemo(() => createGroupFileSource(groupId), [groupId])
  const memberSourcesRef = useRef(new Map<string, WorkspaceFileSource>())
  const memberSourceFor = useCallback((memberId: string): WorkspaceFileSource => {
    let source = memberSourcesRef.current.get(memberId)
    if (source === undefined) {
      source = createGroupMemberFileSource(groupId, memberId)
      memberSourcesRef.current.set(memberId, source)
    }
    return source
  }, [groupId])
  useEffect(() => {
    memberSourcesRef.current = new Map()
  }, [groupId])

  const openGroupFile = useCallback((rawPath: string): void => {
    const path = normalizeBotWorkspacePath(rawPath)
    if (path === null) {
      setFeedback({
        tone: 'error',
        message: t('{path} isn’t in this room’s workspace.', { path: rawPath }),
      })
      return
    }
    const key = `group:${path}`
    setFileTabs((current) => ({
      open: current.open.some((tab) => tab.key === key)
        ? current.open
        : [...current.open, { kind: 'group', key, path }],
      activeKey: key,
    }))
  }, [t])

  const openMemberTab = useCallback((
    member: { id: string; name: string; hostId: string; botId: string },
    rawPath: string,
  ): void => {
    const path = normalizeBotWorkspacePath(rawPath)
    if (path === null) {
      setFeedback({
        tone: 'error',
        message: t('{path} isn’t in this room’s workspace.', { path: rawPath }),
      })
      return
    }
    const key = `member:${member.id}:${path}`
    setFileTabs((current) => ({
      open: current.open.some((tab) => tab.key === key)
        ? current.open
        : [...current.open, {
            kind: 'member',
            key,
            path,
            memberId: member.id,
            memberName: member.name,
            hostId: member.hostId,
            botId: member.botId,
          }],
      activeKey: key,
    }))
  }, [t])

  const openMemberFile = useCallback((member: BotGroupMember, path: string): void => {
    openMemberTab({ id: member.id, name: member.name, hostId: member.botHostId, botId: member.botId }, path)
  }, [openMemberTab])

  // Chat/file links resolve inside the room workspace, or into a remote member's
  // workspace when the file index attributes the path to that member.
  const openFileLink = useCallback((rawPath: string, preferredMemberId?: string): void => {
    const current = groupRef.current
    const path = normalizeBotWorkspacePath(rawPath)
    if (current === null || path === null) {
      setFeedback({
        tone: 'error',
        message: t('{path} isn’t in this room’s workspace.', { path: rawPath }),
      })
      return
    }
    const activeMembers = new Set(current.members.map((member) => member.id))
    const entriesForPath = current.files.filter((entry) => entry.path === path)
    let memberId = ''
    if (preferredMemberId !== undefined && preferredMemberId !== '') {
      const match = entriesForPath.find((entry) => entry.memberId === preferredMemberId && entry.workspaceKind === 'bot')
      if (match !== undefined && activeMembers.has(match.memberId)) memberId = match.memberId
    }
    if (memberId === '') {
      const hasGroupEntry = entriesForPath.some((entry) => entry.workspaceKind === 'group')
      if (!hasGroupEntry) {
        const botEntry = [...entriesForPath]
          .filter((entry) => entry.workspaceKind === 'bot' && activeMembers.has(entry.memberId))
          .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0]
        if (botEntry !== undefined) memberId = botEntry.memberId
      }
    }
    if (memberId !== '') {
      const member = current.members.find((candidate) => candidate.id === memberId)
      if (member !== undefined) {
        openMemberFile(member, path)
        return
      }
    }
    openGroupFile(path)
  }, [openGroupFile, openMemberFile, t])

  const refuseFileLink = useCallback((rawPath: string): void => {
    setFeedback({
      tone: 'error',
      message: t('{path} isn’t in this room’s workspace.', { path: rawPath }),
    })
  }, [t])

  function closeFileTab(key: string): void {
    setFileTabs((current) => {
      const open = current.open.filter((tab) => tab.key !== key)
      // Closing the active file returns to Room Chat; other file tabs stay open.
      const activeKey = current.activeKey === key ? null : current.activeKey
      return { open, activeKey }
    })
  }

  const activeTab = fileTabs.activeKey === null
    ? null
    : fileTabs.open.find((tab) => tab.key === fileTabs.activeKey) ?? null

  async function sendPost(text: string, attachmentIds: string[]): Promise<boolean> {
    const current = groupRef.current
    if (current === null) return false
    const temp: BotGroupOptimisticPost = {
      id: `temp_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      text,
      createdAt: new Date().toISOString(),
      attachments: takeOptimisticGroupAttachments(attachmentIds),
    }
    setOptimisticPosts((posts) => [...posts, temp])
    setFeedback(null)
    try {
      const result = await createBotGroupPost(current.id, text, attachmentIds)
      setOptimisticPosts((posts) => posts.filter((post) => post.id !== temp.id))
      applyGroup(result.group)
      return true
    } catch (cause) {
      setOptimisticPosts((posts) => posts.filter((post) => post.id !== temp.id))
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The post could not be sent.'), t),
      })
      return false
    }
  }

  async function retryTurn(turn: BotGroupTurn): Promise<void> {
    if (retryingTurnId !== null) return
    setRetryingTurnId(turn.id)
    setFeedback(null)
    try {
      const result = await retryBotGroupTurn(groupId, turn.id)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The turn could not be retried.'), t),
      })
    } finally {
      setRetryingTurnId(null)
    }
  }

  async function openWorker(worker: BotGroupWorker): Promise<void> {
    if (onOpenWorker === undefined) return
    setFeedback(null)
    try {
      await onOpenWorker(worker)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: cause instanceof Error && cause.message !== ''
          ? cause.message
          : t('Could not open the worker session.'),
      })
    }
  }

  async function stopWorker(worker: BotGroupWorker): Promise<void> {
    if (stoppingWorkerId !== null) return
    const hostId = worker.botHostId ?? ''
    const botId = worker.botId ?? ''
    if (hostId === '' || botId === '') return
    setStoppingWorkerId(worker.id)
    setFeedback(null)
    try {
      await stopBotWorker(hostId, botId, worker.id)
      setSnapshotNonce((value) => value + 1)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The worker could not be stopped.'), t),
      })
    } finally {
      setStoppingWorkerId(null)
    }
  }

  async function respondRequest(requestId: string, input: BotGroupRespondInput): Promise<void> {
    try {
      const result = await respondBotGroupRequest(groupId, requestId, input)
      applyGroup(result.group)
    } catch (cause) {
      setSnapshotNonce((value) => value + 1)
      throw new Error(describeGroupError(cause, t('The response could not be sent.'), t))
    }
  }

  async function stopRoom(): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await stopBotGroup(current.id)
      applyGroup(result.group)
      showToast(t('Stopped {room}', { room: result.group.name }))
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The room could not be stopped.'), t),
      })
    }
  }

  function requestRemoveMember(member: BotGroupMember): void {
    setRemoveError(null)
    setRemoveTarget(member)
  }

  async function confirmRemoveMember(): Promise<void> {
    const target = removeTarget
    const room = groupRef.current
    if (target === null || room === null || removeBusy) return
    setRemoveBusy(true)
    setRemoveError(null)
    try {
      const result = await removeBotGroupMember(room.id, target.id)
      applyGroup(result.group)
      setRemoveTarget(null)
      showToast(t('Removed {name} from {room}', { name: target.name, room: result.group.name }))
    } catch (cause) {
      setRemoveError(describeGroupError(cause, t('The member could not be removed.'), t))
      setSnapshotNonce((value) => value + 1)
    } finally {
      setRemoveBusy(false)
    }
  }

  function mentionMember(member: BotGroupMember): void {
    setFileTabs((current) => ({ ...current, activeKey: null }))
    window.requestAnimationFrame(() => {
      composerRef.current?.insertMention?.(member.name)
      composerRef.current?.focus()
    })
  }

  async function changeReplyMode(mode: BotGroupReplyMode): Promise<boolean> {
    const current = groupRef.current
    if (current === null) return false
    setFeedback(null)
    try {
      const result = await updateBotGroup(current.id, { replyMode: mode })
      applyGroup(result.group)
      return true
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The reply settings could not be updated.'), t),
      })
      setSnapshotNonce((value) => value + 1)
      return false
    }
  }

  async function makeCoordinator(member: BotGroupMember): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await updateBotGroup(current.id, {
        replyMode: { kind: 'bot', botId: member.botId },
      })
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The reply settings could not be updated.'), t),
      })
    }
  }

  function openMemberChat(member: BotGroupMember): void {
    setFeedback(null)
    const opened = onOpenBotChat(member)
    if (opened) return
    setFeedback({
      tone: 'error',
      message: member.hostOnline
        ? t('{name} is no longer available.', { name: member.name })
        : t('{name}’s computer is offline.', { name: member.name }),
    })
  }

  function openMemberFromMemberTab(tab: Extract<GroupFileTab, { kind: 'member' }>, rawPath: string): void {
    openMemberTab(
      { id: tab.memberId, name: tab.memberName, hostId: tab.hostId, botId: tab.botId },
      rawPath,
    )
  }

  const hasActiveTurns = group !== null && group.posts.some((post) =>
    post.turns.some((turn) => turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'cancelled'))
  const hasActiveWorkers = group !== null && group.posts.some((post) =>
    post.turns.some((turn) => (turn.workers ?? []).some((worker) =>
      worker.status === 'starting' || worker.status === 'running' || worker.status === 'waiting')))
  const now = useNow(hasActiveTurns || hasActiveWorkers)

  const postSignature = group === null
    ? ''
    : [
        group.id,
        group.posts.map((post) => [
          post.id,
          post.turns.map((turn) => `${turn.id}:${turn.status}:${turn.replyText?.length ?? 0}:${turn.streamingText?.length ?? 0}:${(turn.handoffTo ?? []).length}:${turn.pendingRequest?.requestId ?? ''}`).join(','),
          post.receipts.length,
        ].join('|')).join(';'),
        optimisticPosts.map((post) => post.id).join(','),
      ].join('\u0000')

  useEffect(() => {
    const scroll = scrollRef.current
    if (scroll === null) return
    scroll.scrollTop = scroll.scrollHeight
  }, [postSignature])

  const status = group === null ? null : groupSnapshotRoomStatus(group)
  const statusLabel = status === null ? '' : groupRoomStatusLabel(status, t)

  const headerMenuItems: MenuItem[] = group === null ? [] : [
    {
      key: 'rename',
      label: t('Rename…'),
      icon: <PencilIcon />,
      onSelect: () => onRequestRename(group),
    },
    {
      key: 'members',
      label: t('Manage members…'),
      icon: <Users className="h-3.5 w-3.5" />,
      onSelect: () => {
        setSidePanel('members')
        setMembersOpen(true)
      },
    },
    {
      key: 'stop',
      label: t('Stop room'),
      icon: <StopIcon />,
      separatorBefore: true,
      disabled: group.stopped,
      onSelect: () => { void stopRoom() },
    },
    {
      key: 'delete',
      label: t('Delete group…'),
      icon: <RemoveIcon />,
      danger: true,
      separatorBefore: true,
      onSelect: () => onRequestDelete(group),
    },
  ]

  const tabItems: BotWorkspaceFileTab[] = fileTabs.open.map((tab) => ({
    key: tab.key,
    label: tab.kind === 'group'
      ? groupFileTabLabel(tab.path)
      : `${tab.memberName} · ${groupFileTabLabel(tab.path)}`,
    title: tab.kind === 'group' ? tab.path : `${tab.memberName} · ${tab.path}`,
  }))

  if (phase === 'loading') {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel" aria-label={t('Group workspace')}>
        <div className="flex min-h-0 flex-1 items-center justify-center text-[12px] text-muted">
          {t('Opening room…')}
        </div>
      </section>
    )
  }

  if (phase === 'error' || group === null) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel" aria-label={t('Group workspace')}>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <strong className="text-[13px] font-semibold text-ink">
            {missing ? t('This group is no longer available.') : t('Could not open this room.')}
          </strong>
          <p className="max-w-[28rem] text-[11.5px] leading-relaxed text-muted">{loadError}</p>
          <div className="flex items-center gap-2">
            {!missing ? (
              <Button size="sm" onClick={() => setLoadNonce((value) => value + 1)}>{t('Retry')}</Button>
            ) : null}
            <Button size="sm" variant={missing ? 'primary' : 'secondary'} onClick={onBackToWorkbench}>
              {t('Back to workbench')}
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const hostOffline = !group.hostOnline
  const noLocalMember = group.localMemberCount === 0
  const composerDisabled = hostOffline || noLocalMember
  const composerDisabledReason = hostOffline
    ? t('The room host is offline.')
    : noLocalMember
      ? t('Add a bot on this computer to post.')
      : null
  const membersCount = group.members.length
  const groupActiveWorkers = group.members.reduce(
    (total, member) => total + (member.activeWorkers?.length ?? 0),
    0,
  )
  const groupActivityNeedsYou = group.pendingRequests.length > 0 ||
    group.members.some((member) => (member.activeWorkers ?? []).some((worker) => worker.status === 'waiting'))

  return (
    <section className="flex min-h-0 min-w-0 flex-1 gap-2" aria-label={t('Group workspace')}>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel">
        <header className="flex h-11 shrink-0 items-center gap-2.5 border-b border-line bg-panel px-4">
          <BotGroupFaces members={group.members} large />
          <span className="min-w-0 truncate text-[13px] font-semibold tracking-[-0.005em] text-ink">
            {group.name}
          </span>
          {status !== null ? (
            <Badge
              status={groupBadgeStatus(status.dotTone)}
              text={statusLabel}
              title={statusLabel}
            />
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-pressed={sidePanel === 'activity'}
              aria-label={t('Activity panel')}
              title={t('Activity panel')}
              onClick={() => setSidePanel((current) => (current === 'activity' ? null : 'activity'))}
              className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                sidePanel === 'activity' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <ActivityIcon className="h-3.5 w-3.5" />
              <span>{t('Activity')}</span>
              {groupActivityNeedsYou ? (
                <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              ) : null}
            </button>
            <button
              type="button"
              aria-pressed={sidePanel === 'members'}
              aria-label={t('Members panel')}
              title={t('Members panel')}
              onClick={() => setSidePanel((current) => (current === 'members' ? null : 'members'))}
              className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                sidePanel === 'members' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('Members')}</span>
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-panel-raised px-1 font-mono text-[9px] tabular-nums text-muted">
                {membersCount}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={sidePanel === 'files'}
              aria-label={t('Files panel')}
              title={t('Files panel')}
              onClick={() => setSidePanel((current) => (current === 'files' ? null : 'files'))}
              className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                sidePanel === 'files' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <Folder className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('Files')}</span>
            </button>
            <button
              type="button"
              aria-label={t('Group actions')}
              title={t('Group actions')}
              aria-haspopup="menu"
              aria-expanded={headerMenu !== null}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setHeaderMenu({ x: rect.left, y: rect.bottom, element: event.currentTarget })
              }}
              className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                headerMenu !== null ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <Ellipsis className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>
        {fileTabs.open.length > 0 ? (
          <BotWorkspaceTabs
            chatStatusTone={groupBadgeStatus(status?.dotTone ?? null)}
            chatStatusLabel={statusLabel}
            chatLabel={t('Room Chat')}
            ariaLabel={t('Group workspace tabs')}
            fileTabs={tabItems}
            activeTabKey={activeTab?.key ?? null}
            onSelectChat={() => setFileTabs((current) => ({ ...current, activeKey: null }))}
            onSelectTab={(key) => setFileTabs((current) => ({ ...current, activeKey: key }))}
            onCloseTab={closeFileTab}
          />
        ) : null}
        {hostOffline ? (
          <div className="shrink-0 px-3 py-1.5">
            <Alert
              type="warning"
              showIcon
              message={t('Room host is offline. Posting is read-only and files are unavailable until it reconnects.')}
            />
          </div>
        ) : null}
        {!hostOffline && noLocalMember ? (
          <div className="shrink-0 px-3 py-1.5">
            <Alert
              type="warning"
              showIcon
              message={t('This room has no bot on this computer. Add one to keep posting.')}
              action={(
                <Button size="sm" variant="secondary" onClick={() => {
                  setSidePanel('members')
                  setMembersOpen(true)
                }}>
                  {t('Add members')}
                </Button>
              )}
            />
          </div>
        ) : null}
        {feedback !== null ? (
          <div className="shrink-0 px-3 py-1.5">
            <Alert
              type={feedback.tone === 'error' ? 'error' : 'info'}
              showIcon
              closable
              message={feedback.message}
              onClose={() => setFeedback(null)}
            />
          </div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className={activeTab === null ? 'relative flex min-h-0 min-w-0 flex-1 flex-col' : 'hidden'}>
            <div className="chat-pane">
              <div className="chat-viewport">
                <div className="chat-scroll" ref={scrollRef}>
                  <BotGroupTranscript
                    group={group}
                    now={now}
                    optimisticPosts={optimisticPosts}
                    retryingTurnId={retryingTurnId}
                    onRetryTurn={(turn) => { void retryTurn(turn) }}
                    onOpenFileLink={openFileLink}
                    onRefuseFileLink={refuseFileLink}
                    onOpenWorker={onOpenWorker === undefined ? undefined : (worker) => { void openWorker(worker) }}
                    onStopWorker={(worker) => { void stopWorker(worker) }}
                    stoppingWorkerId={stoppingWorkerId}
                  />
                </div>
              </div>
              <BotGroupApprovalDock group={group} onRespond={respondRequest} />
              <BotGroupRoomComposer
                ref={composerRef}
                groupId={group.id}
                roomName={group.name}
                members={group.members}
                disabled={composerDisabled}
                disabledReason={composerDisabledReason}
                replies={<BotGroupReplyPicker group={group} onChange={changeReplyMode} />}
                onSubmit={sendPost}
              />
            </div>
          </div>
          {activeTab !== null ? (
            <BotFileViewer
              key={activeTab.key}
              hostId={activeTab.kind === 'group' ? group.hostId : activeTab.hostId}
              botId={activeTab.kind === 'group' ? '' : activeTab.botId}
              path={activeTab.path}
              workspacePath={activeTab.kind === 'group' ? group.workspacePath : ''}
              rootLabel={activeTab.kind === 'group' ? group.folder : activeTab.memberName}
              localHostId={activeTab.kind === 'group' ? localHostId : null}
              source={activeTab.kind === 'group' ? groupSource : memberSourceFor(activeTab.memberId)}
              onOpenFile={(target) => {
                if (activeTab.kind === 'group') openFileLink(target)
                else openMemberFromMemberTab(activeTab, target)
              }}
              onRevealPath={activeTab.kind === 'group' ? onRevealPath : undefined}
            />
          ) : null}
        </div>
      </section>
      {sidePanel !== null ? (
        <RightSidebar
          label={t('Group sidebar')}
          tabs={[
            {
              key: 'activity',
              label: t('Activity'),
              icon: <ActivityIcon className="h-3.5 w-3.5" />,
              dot: groupActivityNeedsYou,
              count: groupActiveWorkers > 0 ? groupActiveWorkers : undefined,
            },
            {
              key: 'members',
              label: t('Members'),
              icon: <Users className="h-3.5 w-3.5" aria-hidden="true" />,
              count: membersCount,
            },
            {
              key: 'files',
              label: t('Files'),
              icon: <Folder className="h-3.5 w-3.5" aria-hidden="true" />,
            },
          ]}
          active={sidePanel}
          onSelect={(key) => setSidePanel(key === 'activity' ? 'activity' : key === 'members' ? 'members' : 'files')}
          onClose={() => setSidePanel(null)}
          closeLabel={t('Close side panel')}
          resizeLabel={t('Resize sidebar')}
          widthKey="icode.group.sidebarWidth"
          content={{
            activity: (
              <BotGroupActivityPanel
                group={group}
                stoppingWorkerId={stoppingWorkerId}
                onOpenWorker={onOpenWorker === undefined ? undefined : (worker) => { void openWorker(worker) }}
                onStopWorker={(worker) => { void stopWorker(worker) }}
              />
            ),
            members: (
              <BotGroupMembersPanel
                group={group}
                localHostId={localHostId}
                onOpenBotChat={openMemberChat}
                onMentionMember={mentionMember}
                onMakeCoordinator={(member) => { void makeCoordinator(member) }}
                onRequestRemove={requestRemoveMember}
                onManageMembers={() => setMembersOpen(true)}
              />
            ),
            files: (
              <BotGroupFilesPanel
                group={group}
                active={sidePanel === 'files'}
                activeFileKey={activeTab?.key ?? null}
                localHostId={localHostId}
                refreshKey={snapshotVersion}
                onOpenGroupFile={openGroupFile}
                onOpenMemberFile={openMemberFile}
                onRevealPath={onRevealPath}
              />
            ),
          }}
        />
      ) : null}
      <Menu
        open={headerMenu !== null}
        anchor={headerMenu}
        items={headerMenuItems}
        onClose={() => setHeaderMenu(null)}
        ariaLabel={t('Group actions')}
      />
      <BotGroupMembersDialog
        open={membersOpen}
        group={group}
        entries={entries}
        hosts={hosts}
        localHostId={localHostId}
        onClose={() => setMembersOpen(false)}
        onGroupUpdated={(updated) => applyGroup(updated)}
        onApplied={() => setFeedback(null)}
        onRequestDelete={(target) => {
          setMembersOpen(false)
          onRequestDelete(target)
        }}
      />
      <Dialog
        open={removeTarget !== null}
        title={removeTarget === null
          ? ''
          : t('Remove {name} from {room}?', { name: removeTarget.name, room: group.name })}
        description={t('The bot stops receiving posts in this room.')}
        onClose={() => {
          if (removeBusy) return
          setRemoveTarget(null)
          setRemoveError(null)
        }}
        footer={(
          <>
            <Button
              variant="ghost"
              disabled={removeBusy}
              onClick={() => {
                setRemoveTarget(null)
                setRemoveError(null)
              }}
            >
              {t('Cancel')}
            </Button>
            <Button tone="danger" loading={removeBusy} onClick={() => { void confirmRemoveMember() }}>
              {t('Remove')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {t('The bot keeps its own chat, workspace files and settings. Posts it already answered stay in this room. A group needs at least one bot on this computer.')}
          </div>
          <p className="text-[11px] text-muted">
            {t('You can add it back from Add or remove members.')}
          </p>
          {removeError !== null ? <Alert type="error" showIcon message={removeError} /> : null}
        </div>
      </Dialog>
      {toast !== null ? (
        <div className="group-toast" role="status">{toast}</div>
      ) : null}
    </section>
  )
}

