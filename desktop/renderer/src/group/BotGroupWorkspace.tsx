import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  createBotGroupPost,
  createGroupFileSource,
  createGroupMemberFileSource,
  deleteBotGroupQueuedTurn,
  getBotGroup,
  removeBotGroupMember,
  respondBotGroupRequest,
  resumeBotGroupQueue,
  retryBotGroupTurn,
  sendBotGroupTurnNow,
  steerBotGroupTurn,
  stopBotGroup,
  updateBotGroup,
  updateBotGroupQueuedTurn,
} from '@shared/client/api/groups'
import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import { stopBotWorker } from '@shared/client/api/workers'
import { ApiError } from '@shared/client/api/client'
import { normalizeBotWorkspacePath } from '@shared/bot/bot-files'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import { groupBadgeStatus, type GroupStatusTone } from '@shared/bot/group-status'
import type { BotGroup, BotGroupMember, BotGroupReplyMode, BotGroupRespondInput, BotGroupTurn, BotGroupWorker } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { WorkspaceFileSource } from '@shared/client/types/files'
import type { ChatRow } from '@shared/chat/projection'
import {
  buildGroupStatusView,
  groupStatusNote,
  type GroupStatusState,
} from '@shared/group/group-view-model'
import type { ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import { ChatSelectionQuote } from '@shared/session/chat/transcript/actions/ChatSelectionQuote'
import { useChatTranscriptContextMenu } from '@shared/session/chat/transcript/use-chat-transcript-context-menu'
import { useNow } from '@shared/session/chat/use-now'
import { ChatSubagentStatusBar } from '@shared/session/chat/work/ChatSubagentStatusBar'
import { ChatSubagentView } from '@shared/session/chat/work/ChatSubagentView'
import { Alert, Badge, Button, Dialog, IconButton, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { ArrowDown, Ellipsis, Folder, Users } from '@shared/ui/icons'
import { ActivityIcon, PanelRightIcon, PencilIcon, RemoveIcon, StopIcon } from '@shared/workbench/icons'
import { RightSidebar } from '@shared/workbench/RightSidebar'
import { BotFileViewer } from '../bot/BotFileViewer'
import { BotWorkspaceTabs, type BotWorkspaceFileTab } from '../BotWorkspaceTabs'
import { useT } from '../i18n'
import type { BotEntry } from '../use-bot-directory'
import { BotGroupActivityPanel } from './BotGroupActivityPanel'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BotGroupFilesPanel } from './BotGroupFilesPanel'
import { BotGroupMembersDialog } from './BotGroupMembersDialog'
import { BotGroupMembersPanel } from './BotGroupMembersPanel'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'
import { BotGroupTranscript, type BotGroupOptimisticPost } from './BotGroupTranscript'
import { describeGroupError, replyModeLabel } from './form'
import { groupFileTabLabel } from './format'
import { BotGroupRoomComposer } from './group-composer-room'
import { GroupBackgroundDock } from './GroupBackgroundDock'
import { GroupQueueDock } from './GroupQueueDock'
import {
  GroupSeatBridges,
  useGroupSeatRegistry,
  type GroupSeatRecord,
} from './GroupSeatRegistry'
import { GroupWorkerStrip } from './GroupWorkerStrip'
import { forgetOptimisticGroupAttachment, takeOptimisticGroupAttachments } from './optimistic-attachments'
import { useGroupEvents } from './use-group-events'

const NO_ROWS: ChatRow[] = []

type GroupSidePanel = 'items' | 'members' | 'files'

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

function groupStatusLabel(
  state: GroupStatusState,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  switch (state) {
    case 'working': return t('Working')
    case 'waiting': return t('Waiting')
    case 'idle': return t('Idle')
    case 'stopped': return t('Stopped')
    default: return t('Offline')
  }
}

function groupStatusTone(state: GroupStatusState): GroupStatusTone {
  switch (state) {
    case 'working': return 'info'
    case 'waiting': return 'warning'
    case 'idle': return 'success'
    default: return null
  }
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
  const [sidePanel, setSidePanel] = useState<GroupSidePanel | null>('items')
  const [fileTabs, setFileTabs] = useState<{ open: GroupFileTab[]; activeKey: string | null }>({
    open: [],
    activeKey: null,
  })
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'info'; message: string } | null>(null)
  const [optimisticPosts, setOptimisticPosts] = useState<BotGroupOptimisticPost[]>([])
  const [retryingTurnId, setRetryingTurnId] = useState<string | null>(null)
  const [stoppingMemberId, setStoppingMemberId] = useState<string | null>(null)
  const [stoppingWorkerId, setStoppingWorkerId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [membersOpen, setMembersOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<BotGroupMember | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [headerMenu, setHeaderMenu] = useState<MenuAnchor | null>(null)
  const [selectedRequestMemberId, setSelectedRequestMemberId] = useState<string | null>(null)
  const [itemsMemberFilter, setItemsMemberFilter] = useState<string | null>(null)
  const [subagentTarget, setSubagentTarget] = useState<{ memberId: string; agentId: string } | null>(null)
  const [pinned, setPinned] = useState(true)
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null)
  const [transcriptNode, setTranscriptNode] = useState<HTMLDivElement | null>(null)

  const seatRegistry = useGroupSeatRegistry()
  const seats = seatRegistry.seats

  const groupRef = useRef<BotGroup | null>(null)
  const fetchSeqRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const quoteRootRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const openMembersHandledRef = useRef(0)
  const lastSidePanelRef = useRef<GroupSidePanel>('items')
  const postSeqRef = useRef(0)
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

  const setScrollNodeRef = useCallback((node: HTMLDivElement | null): void => {
    scrollRef.current = node
    setScrollNode(node)
  }, [])

  const setTranscriptRootRef = useCallback((node: HTMLDivElement | null): void => {
    quoteRootRef.current = node
    setTranscriptNode(node)
  }, [])

  const showSidePanel = useCallback((panel: GroupSidePanel): void => {
    lastSidePanelRef.current = panel
    setSidePanel(panel)
  }, [])

  const toggleSidePanel = useCallback((): void => {
    setSidePanel((current) => (current === null ? lastSidePanelRef.current : null))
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
    lastSidePanelRef.current = 'items'
    setSidePanel('items')
    setFileTabs({ open: [], activeKey: null })
    setFeedback(null)
    setOptimisticPosts([])
    setRetryingTurnId(null)
    setStoppingMemberId(null)
    setStoppingWorkerId(null)
    setToast(null)
    setMembersOpen(false)
    setRemoveTarget(null)
    setRemoveError(null)
    setHeaderMenu(null)
    setSelectedRequestMemberId(null)
    setItemsMemberFilter(null)
    setSubagentTarget(null)
    setSnapshotVersion(0)
    openMembersHandledRef.current = 0
    pinnedRef.current = true
    setPinned(true)
    const scroll = scrollRef.current
    if (scroll !== null) scroll.scrollTop = scroll.scrollHeight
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
    showSidePanel('members')
    setMembersOpen(true)
  }, [group, openMembersSignal, showSidePanel])

  // Drop a selected member filter when that member leaves the room.
  useEffect(() => {
    if (group === null || itemsMemberFilter === null) return
    if (!group.members.some((member) => member.id === itemsMemberFilter)) setItemsMemberFilter(null)
  }, [group, itemsMemberFilter])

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

  async function submitOptimisticPost(temp: BotGroupOptimisticPost): Promise<boolean> {
    const current = groupRef.current
    if (current === null) return false
    setFeedback(null)
    try {
      const result = await createBotGroupPost(current.id, temp.text, [...(temp.attachmentIds ?? [])])
      setOptimisticPosts((posts) => posts.filter((post) => post.id !== temp.id))
      applyGroup(result.group)
      return true
    } catch (cause) {
      const message = describeGroupError(cause, t('The post could not be sent.'), t)
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        // A rejected post (for example a /compact without an audience) keeps
        // the composer draft and staged attachments so it can be fixed.
        setOptimisticPosts((posts) => posts.filter((post) => post.id !== temp.id))
        for (const id of temp.attachmentIds ?? []) forgetOptimisticGroupAttachment(id)
        setFeedback({ tone: 'error', message })
        return false
      }
      setOptimisticPosts((posts) => posts.map((post) => (
        post.id === temp.id ? { ...post, state: 'failed', error: message } : post
      )))
      return true
    }
  }

  async function sendPost(text: string, attachmentIds: string[]): Promise<boolean> {
    const current = groupRef.current
    if (current === null) return false
    postSeqRef.current += 1
    const temp: BotGroupOptimisticPost = {
      id: `temp_${Date.now()}_${postSeqRef.current}`,
      text,
      createdAt: new Date().toISOString(),
      attachments: takeOptimisticGroupAttachments(attachmentIds),
      attachmentIds: [...attachmentIds],
      state: 'sending',
    }
    setOptimisticPosts((posts) => [...posts, temp])
    return submitOptimisticPost(temp)
  }

  async function retryOptimisticPost(post: BotGroupOptimisticPost): Promise<void> {
    setOptimisticPosts((posts) => posts.map((entry) => (
      entry.id === post.id ? { ...entry, state: 'sending', error: undefined } : entry
    )))
    await submitOptimisticPost({ ...post, state: 'sending', error: undefined })
  }

  function discardOptimisticPost(post: BotGroupOptimisticPost): void {
    for (const id of post.attachmentIds ?? []) forgetOptimisticGroupAttachment(id)
    setOptimisticPosts((posts) => posts.filter((entry) => entry.id !== post.id))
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

  async function stopMember(memberId: string, memberName?: string): Promise<void> {
    const current = groupRef.current
    if (current === null || stoppingMemberId !== null) return
    setStoppingMemberId(memberId)
    setFeedback(null)
    try {
      const result = await stopBotGroup(current.id, memberId)
      applyGroup(result.group)
      if (memberName !== undefined && memberName !== '') {
        showToast(t('Stopped {name}', { name: memberName }))
      }
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The member could not be stopped.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    } finally {
      setStoppingMemberId(null)
    }
  }

  async function resumeQueue(memberId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await resumeBotGroupQueue(current.id, memberId)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('Queued posts could not be resumed.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    }
  }

  async function steerQueuedTurn(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await steerBotGroupTurn(current.id, turnId)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('This message could not be steered into the running turn.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    }
  }

  async function sendQueuedTurnNow(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await sendBotGroupTurnNow(current.id, turnId)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The member is busy — stop or wait for the current turn first.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    }
  }

  async function editQueuedTurn(turnId: string, text: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await updateBotGroupQueuedTurn(current.id, turnId, text)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The queued message could not be updated.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    }
  }

  async function deleteQueuedTurn(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await deleteBotGroupQueuedTurn(current.id, turnId)
      applyGroup(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The queued message could not be removed.'), t),
      })
      setSnapshotNonce((value) => value + 1)
    }
  }

  function replyToTurn(turn: BotGroupTurn): void {
    window.requestAnimationFrame(() => {
      composerRef.current?.replyTo?.(turn.memberName)
      composerRef.current?.focus()
    })
  }

  function openGroupSubagent(memberId: string, agentId: string): void {
    const seat = seats.get(memberId) as GroupSeatRecord | undefined
    if (seat === undefined) {
      setFeedback({
        tone: 'error',
        message: t('Subagent history is unavailable while this member’s seat is offline.'),
      })
      return
    }
    seat.controller.openSubagent(agentId)
    setSubagentTarget({ memberId, agentId })
  }

  function escapeStop(): void {
    const current = groupRef.current
    if (current === null) return
    const active = current.posts.some((post) => post.turns.some((turn) =>
      turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting')) ||
      current.pendingRequests.length > 0
    if (!active) return
    void stopRoom()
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

  const hasLiveTurns = group !== null && group.posts.some((post) =>
    post.turns.some((turn) => turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting'))
  const hasActiveWorkers = group !== null && group.posts.some((post) =>
    post.turns.some((turn) => (turn.workers ?? []).some((worker) =>
      worker.status === 'starting' || worker.status === 'running' || worker.status === 'waiting')))
  const now = useNow(hasLiveTurns || hasActiveWorkers)

  const subagentSeat = subagentTarget === null ? undefined : seats.get(subagentTarget.memberId)
  const subagentOpen = subagentTarget !== null && subagentSeat !== undefined &&
    subagentSeat.controller.openAgentId !== null
  const quoteToComposer = useCallback((text: string): void => {
    // Quoting a member's reply addresses that member automatically, matching
    // the reply affordance without requiring a second click.
    const selection = window.getSelection()
    const anchor = selection?.anchorNode ?? null
    const element = anchor instanceof Element ? anchor : anchor?.parentElement ?? null
    const article = element?.closest<HTMLElement>('article[data-turn-id]') ?? null
    const turnId = article?.dataset.turnId ?? ''
    const group = groupRef.current
    const turn = turnId === '' || group === null
      ? undefined
      : group.posts.flatMap((post) => post.turns).find((entry) => entry.id === turnId)
    if (turn !== undefined) composerRef.current?.replyTo?.(turn.memberName)
    composerRef.current?.appendQuote(text)
  }, [])
  const canQuote = group !== null && group.hostOnline && group.localMemberCount > 0 &&
    activeTab === null && !subagentOpen
  const transcriptContextMenu = useChatTranscriptContextMenu({
    rows: NO_ROWS,
    rootRef: quoteRootRef,
    translate: t,
    ...(canQuote ? { onQuote: quoteToComposer } : {}),
  })

  useEffect(() => {
    if (!subagentOpen || activeTab !== null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Escape'
        || event.defaultPrevented
        || event.metaKey
        || event.ctrlKey
        || event.altKey
      ) {
        return
      }
      const target = event.target
      if (target instanceof HTMLElement) {
        if (target.isContentEditable) return
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        if (target.closest('[role="dialog"], [role="menu"]') !== null) return
      }
      event.preventDefault()
      subagentSeat?.controller.goBackFromSubagent()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, subagentOpen, subagentSeat])

  const postSignature = group === null
    ? ''
    : [
        group.id,
        group.posts.map((post) => [
          post.id,
          post.turns.map((turn) => `${turn.id}:${turn.status}:${turn.replyText?.length ?? 0}:${turn.streamingText?.length ?? 0}:${(turn.handoffTo ?? []).length}:${turn.pendingRequest?.requestId ?? ''}`).join(','),
          post.receipts.length,
        ].join('|')).join(';'),
        optimisticPosts.map((post) => `${post.id}:${post.state ?? ''}`).join(','),
      ].join('\u0000')

  const onScroll = useCallback((): void => {
    const element = scrollRef.current
    if (element === null) return
    const nextPinned = element.scrollHeight - element.scrollTop - element.clientHeight <= 90
    pinnedRef.current = nextPinned
    setPinned(nextPinned)
  }, [])

  const jumpToLatest = useCallback((): void => {
    pinnedRef.current = true
    setPinned(true)
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [])

  useEffect(() => {
    if (!pinnedRef.current) return
    const scroll = scrollRef.current
    if (scroll === null) return
    scroll.scrollTop = scroll.scrollHeight
  }, [postSignature])

  // Paced text and live rows grow without a snapshot change; keep a pinned
  // transcript at the bottom while they reveal.
  useEffect(() => {
    if (phase !== 'ready' || transcriptNode === null || scrollNode === null) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!pinnedRef.current || scrollNode.clientHeight === 0) return
      scrollNode.scrollTop = scrollNode.scrollHeight
    })
    observer.observe(transcriptNode)
    observer.observe(scrollNode)
    return () => observer.disconnect()
  }, [phase, scrollNode, transcriptNode])

  const statusView = group === null ? null : buildGroupStatusView(group, seats)
  const statusLabel = statusView === null ? '' : groupStatusLabel(statusView.state, t)
  const statusNote = statusView === null ? '' : groupStatusNote(statusView, t)
  const statusTone = statusView === null ? null : groupStatusTone(statusView.state)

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
        showSidePanel('members')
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
  const sidePanelOpen = sidePanel !== null
  const sidePanelToggleNeedsYou = groupActivityNeedsYou && !sidePanelOpen

  return (
    <section className="flex min-h-0 min-w-0 flex-1 gap-2" aria-label={t('Group workspace')}>
      <GroupSeatBridges
        members={group.members}
        visible={activeTab === null}
        {...(group.workspacePath === '' ? {} : { workspaceRoot: group.workspacePath })}
        report={seatRegistry.report}
      />
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel">
        <header className="flex h-11 shrink-0 items-center gap-2.5 border-b border-line bg-panel px-4">
          <BotGroupFaces members={group.members} large />
          <span className="min-w-0 truncate text-[13px] font-semibold tracking-[-0.005em] text-ink">
            {group.name}
          </span>
          <span
            className="group-header-replies"
            data-group-reply-mode={group.replyMode.kind}
            title={t('Who replies by default')}
          >
            <span className="text-muted">{t('Replies:')}</span>{' '}
            <span className="truncate text-ink">{replyModeLabel(group.replyMode, group.members, t)}</span>
          </span>
          {statusView !== null ? (
            <Badge
              status={groupBadgeStatus(statusTone)}
              text={statusLabel}
              title={statusNote === '' ? statusLabel : statusNote}
            />
          ) : null}
          {statusNote !== '' ? (
            <span
              className="group-status-note min-w-0 max-w-[24rem] truncate text-[10.5px] text-faint"
              data-group-status-note=""
              title={statusNote}
            >
              {statusNote}
            </span>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-expanded={sidePanelOpen}
              aria-label={sidePanelToggleNeedsYou
                ? t('Side panel: Items, Members, Files (needs you)')
                : t('Side panel: Items, Members, Files')}
              title={t('Side panel: Items, Members, Files')}
              onClick={toggleSidePanel}
              className={`relative grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                sidePanelOpen ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <PanelRightIcon className="h-3.5 w-3.5" collapsed={!sidePanelOpen} />
              {sidePanelToggleNeedsYou ? (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              ) : null}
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
            chatStatusTone={groupBadgeStatus(statusTone)}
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
                  showSidePanel('members')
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
              <div className={subagentOpen ? 'hidden' : 'contents'}>
                <div className="chat-viewport">
                  <div className="chat-scroll" ref={setScrollNodeRef} onScroll={onScroll}>
                    <div ref={setTranscriptRootRef} onContextMenu={transcriptContextMenu.onContextMenu}>
                      <BotGroupTranscript
                        group={group}
                        seats={seats}
                        now={now}
                        optimisticPosts={optimisticPosts}
                        retryingTurnId={retryingTurnId}
                        stoppingTurnId={stoppingMemberId}
                        onRetryTurn={(turn) => { void retryTurn(turn) }}
                        onStopTurn={(turn) => { void stopMember(turn.memberId, turn.memberName) }}
                        onReplyToTurn={replyToTurn}
                        onRetryPost={(post) => { void retryOptimisticPost(post) }}
                        onDiscardPost={discardOptimisticPost}
                        onOpenFileLink={openFileLink}
                        onRefuseFileLink={refuseFileLink}
                        onOpenWorker={onOpenWorker === undefined ? undefined : (worker) => { void openWorker(worker) }}
                        onStopWorker={(worker) => { void stopWorker(worker) }}
                        stoppingWorkerId={stoppingWorkerId}
                        onOpenSubagent={openGroupSubagent}
                      />
                    </div>
                  </div>
                  <ChatSelectionQuote
                    rootRef={quoteRootRef}
                    enabled={canQuote && !transcriptContextMenu.menuOpen}
                    onAdd={quoteToComposer}
                  />
                  {transcriptContextMenu.menu}
                  <IconButton
                    className="chat-jump bg-panel/80 shadow-sidebar backdrop-blur-md transition-[opacity,translate,background-color] hover:bg-panel data-[shown=false]:pointer-events-none data-[shown=false]:translate-y-1 data-[shown=false]:opacity-0"
                    size="round"
                    label={t('Jump to latest')}
                    icon={<ArrowDown className="size-4" />}
                    data-shown={!pinned}
                    aria-hidden={pinned || undefined}
                    inert={pinned || undefined}
                    tabIndex={pinned ? -1 : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={jumpToLatest}
                  />
                </div>
                <GroupWorkerStrip
                  group={group}
                  stoppingWorkerId={stoppingWorkerId}
                  onOpenWorker={onOpenWorker === undefined ? undefined : (worker) => { void openWorker(worker) }}
                  onStopWorker={(worker) => { void stopWorker(worker) }}
                />
                {!subagentOpen ? (
                  <GroupBackgroundDock group={group} seats={seats} onOpenSubagent={openGroupSubagent} />
                ) : null}
                <GroupQueueDock
                  group={group}
                  seats={seats}
                  onSteer={steerQueuedTurn}
                  onSendNow={sendQueuedTurnNow}
                  onEdit={editQueuedTurn}
                  onDelete={deleteQueuedTurn}
                  onResume={resumeQueue}
                />
                <BotGroupApprovalDock
                  group={group}
                  selectedMemberId={selectedRequestMemberId}
                  onSelectMember={setSelectedRequestMemberId}
                  onRespond={respondRequest}
                  onCancelRequest={(memberId) => {
                    const member = group.members.find((entry) => entry.id === memberId)
                    void stopMember(memberId, member?.name)
                  }}
                />
                <BotGroupRoomComposer
                  ref={composerRef}
                  groupId={group.id}
                  roomName={group.name}
                  members={group.members}
                  replyMode={group.replyMode}
                  seats={seats}
                  draftScopeKey={`group:${group.id}`}
                  onEscape={escapeStop}
                  disabled={composerDisabled}
                  disabledReason={composerDisabledReason}
                  replies={<BotGroupReplyPicker group={group} onChange={changeReplyMode} />}
                  onSubmit={sendPost}
                />
              </div>
              {subagentOpen && subagentSeat !== undefined && subagentSeat.controller.openAgentId !== null ? (
                <>
                  <ChatSubagentView
                    key={`${subagentSeat.hostId}:${subagentSeat.sessionId}:${subagentSeat.controller.openAgentId}`}
                    hostId={subagentSeat.hostId}
                    sessionId={subagentSeat.sessionId}
                    agentId={subagentSeat.controller.openAgentId}
                    agent={subagentSeat.controller.openAgentRecord ?? null}
                    state={subagentSeat.controller.state}
                    visible={activeTab === null}
                    sessionState={subagentSeat.session?.state}
                    {...(group.workspacePath === '' ? {} : { workspaceRoot: group.workspacePath })}
                    attachmentPreviewPath={(attachmentId) =>
                      chatAttachmentPreviewPath(subagentSeat.hostId, subagentSeat.sessionId, attachmentId)}
                    onLoadHistory={subagentSeat.controller.loadSubagentHistory}
                    onRetry={subagentSeat.controller.retryOpenSubagent}
                    onOpenSubagent={subagentSeat.controller.openSubagent}
                    translate={t}
                  />
                  <GroupBackgroundDock group={group} seats={seats} onOpenSubagent={openGroupSubagent} />
                  <ChatSubagentStatusBar
                    agent={subagentSeat.controller.openAgentRecord ?? null}
                    agentId={subagentSeat.controller.openAgentId}
                    breadcrumb={subagentSeat.controller.openAgentChain}
                    agents={subagentSeat.controller.viewModel.work.subagents}
                    canStop={subagentSeat.controller.openAgentCanStop}
                    stopping={subagentSeat.controller.openAgentStopping}
                    translate={t}
                    onBack={subagentSeat.controller.goBackFromSubagent}
                    onOpenMain={subagentSeat.controller.closeSubagent}
                    onOpenAgent={subagentSeat.controller.openSubagent}
                    onStop={subagentSeat.controller.stopOpenSubagent}
                  />
                </>
              ) : null}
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
              key: 'items',
              label: t('Items'),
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
          onSelect={(key) => showSidePanel(key === 'items' ? 'items' : key === 'members' ? 'members' : 'files')}
          onClose={() => setSidePanel(null)}
          closeLabel={t('Close side panel')}
          resizeLabel={t('Resize sidebar')}
          widthKey="icode.group.sidebarWidth"
          content={{
            items: (
              <BotGroupActivityPanel
                group={group}
                seats={seats}
                stoppingWorkerId={stoppingWorkerId}
                onOpenWorker={onOpenWorker === undefined ? undefined : (worker) => { void openWorker(worker) }}
                onStopWorker={(worker) => { void stopWorker(worker) }}
                onOpenRequest={(memberId) => {
                  setSelectedRequestMemberId(memberId)
                  window.requestAnimationFrame(() => {
                    document
                      .querySelector(`[data-group-request-card="${CSS.escape(memberId)}"]`)
                      ?.scrollIntoView({ block: 'nearest' })
                  })
                }}
                selectedMemberFilter={itemsMemberFilter}
                onSelectMemberFilter={setItemsMemberFilter}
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
                onStopMember={(member) => { void stopMember(member.id, member.name) }}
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

