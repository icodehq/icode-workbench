import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'

import {
  createBotGroupPost,
  createGroupFileSource,
  createGroupMemberFileSource,
  deleteBotGroupQueuedTurn,
  getBotGroup,
  getBotGroupFileIndex,
  getBotGroupItems,
  getBotGroupTranscript,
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
import type {
  BotGroup,
  BotGroupFileEntry,
  BotGroupItems,
  BotGroupMember,
  BotGroupReplyMode,
  BotGroupRespondInput,
  BotGroupTurn,
  BotGroupWorker,
} from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { WorkspaceFileSource } from '@shared/client/types/files'
import type { ChatRow } from '@shared/chat/projection'
import {
  emptyGroupTranscript,
  groupMembersKey,
  latestPageJoinsWindow,
  reduceGroupTranscript,
  type GroupTranscriptMeta,
} from '@shared/group/group-transcript'
import { structuralValuesEqual } from '@shared/group/structural-equal'
import {
  buildGroupStatusView,
  groupHasActiveTurns,
  groupStatusNote,
  type GroupStatusState,
} from '@shared/group/group-view-model'
import type { ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import { ChatSelectionQuote } from '@shared/session/chat/transcript/actions/ChatSelectionQuote'
import { useChatTranscriptContextMenu } from '@shared/session/chat/transcript/use-chat-transcript-context-menu'
import { ChatSubagentStatusBar } from '@shared/session/chat/work/ChatSubagentStatusBar'
import { ChatSubagentView } from '@shared/session/chat/work/ChatSubagentView'
import { Alert, Badge, Button, Dialog, IconButton, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { ArrowDown, Ellipsis, Folder, Users } from '@shared/ui/icons'
import { ActivityIcon, PanelRightIcon, PencilIcon, RemoveIcon, StopIcon } from '@shared/workbench/icons'
import { RightSidebar } from '@shared/workbench/RightSidebar'
import { BotFileViewer } from '../bot/BotFileViewer'
import {
  readGroupWorkspaceState,
  reconcileGroupFileTabs,
  writeGroupWorkspaceState,
  type GroupFileTab,
  type GroupSidePanel,
  type GroupWorkspaceFileTabs,
} from '../bot-workspace-state'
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
import { GroupTurnRowsCache } from './group-turn-rows-cache'
import { GroupWorkerStrip } from './GroupWorkerStrip'
import { forgetOptimisticGroupAttachment, takeOptimisticGroupAttachments } from './optimistic-attachments'
import { useGroupEvents } from './use-group-events'

const NO_ROWS: ChatRow[] = []
const GROUP_TRANSCRIPT_PAGE_LIMIT = 40
const GROUP_EVENT_DEBOUNCE_MS = 150
const GROUP_EARLIER_REFRESH_DEBOUNCE_MS = 150
const GROUP_SHELL_POLL_MS = 15_000
const GROUP_DISCONNECTED_POLL_MS = 10_000
const FILE_INDEX_TTL_MS = 15_000

type BotGroupShell = Omit<BotGroup, 'posts' | 'hasEarlier' | 'beforeSequence'>

function shellFromSnapshot(group: BotGroup): BotGroupShell {
  const copy: Partial<BotGroup> = { ...group }
  delete copy.posts
  delete copy.hasEarlier
  delete copy.beforeSequence
  return copy as BotGroupShell
}

function mergedGroup(shell: BotGroupShell, transcriptPosts: BotGroup['posts'], hasEarlier: boolean, beforeSequence?: number): BotGroup {
  return {
    ...shell,
    posts: transcriptPosts,
    hasEarlier,
    ...(beforeSequence === undefined ? {} : { beforeSequence }),
  }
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
  const [shell, setShell] = useState<BotGroupShell | null>(null)
  const [transcript, dispatchTranscript] = useReducer(
    reduceGroupTranscript,
    undefined,
    () => emptyGroupTranscript(null),
  )
  const [loadNonce, setLoadNonce] = useState(0)
  const [snapshotVersion, setSnapshotVersion] = useState(0)
  const [initialWorkspaceState] = useState(() => readGroupWorkspaceState(groupId))
  const [sidePanel, setSidePanel] = useState<GroupSidePanel | null>(initialWorkspaceState.sidePanel)
  const [fileTabs, setFileTabs] = useState<GroupWorkspaceFileTabs>(initialWorkspaceState.fileTabs)
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'info'; message: string } | null>(null)
  const [fileIndex, setFileIndex] = useState<{
    files: BotGroupFileEntry[]
    loading: boolean
    error: string | null
    loaded: boolean
  }>({ files: [], loading: false, error: null, loaded: false })
  const [items, setItems] = useState<BotGroupItems | null>(null)
  const [itemsLoading, setItemsLoading] = useState(false)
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

  const groupIdRef = useRef(groupId)
  groupIdRef.current = groupId
  const shellRef = useRef<BotGroupShell | null>(shell)
  const groupRef = useRef<BotGroup | null>(null)
  const transcriptRef = useRef(transcript)
  transcriptRef.current = transcript
  const fileIndexRef = useRef(fileIndex)
  fileIndexRef.current = fileIndex
  const itemsRef = useRef<BotGroupItems | null>(items)
  itemsRef.current = items
  const itemsMemberFilterRef = useRef<string | null>(itemsMemberFilter)
  itemsMemberFilterRef.current = itemsMemberFilter
  const sidePanelRef = useRef<GroupSidePanel | null>(sidePanel)
  sidePanelRef.current = sidePanel
  const fileTabsRef = useRef<GroupWorkspaceFileTabs>(fileTabs)
  fileTabsRef.current = fileTabs
  const fetchSeqRef = useRef(0)
  const fileFetchSeqRef = useRef(0)
  const itemsFetchSeqRef = useRef(0)
  const fileIndexAbortRef = useRef<AbortController | null>(null)
  const fileIndexPromiseRef = useRef<Promise<BotGroupFileEntry[]> | null>(null)
  const fileIndexLoadedAtRef = useRef(0)
  const latestPageBeforeSeqRef = useRef<number | undefined>(undefined)
  const earlierRefreshTimerRef = useRef<number | null>(null)
  const earlierRefreshControllerRef = useRef<AbortController | null>(null)
  const earlierRefreshRunningRef = useRef(false)
  const earlierRefreshQueuedRef = useRef(false)
  const earlierRefreshPendingRef = useRef(false)
  const transcriptSyncedVersionRef = useRef<string | undefined>(undefined)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const layoutMetricsRef = useRef<{ scrollHeight: number; clientHeight: number } | null>(null)
  const quoteRootRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const openMembersHandledRef = useRef(0)
  const lastSidePanelRef = useRef<GroupSidePanel>(initialWorkspaceState.sidePanel ?? 'items')
  const postSeqRef = useRef(0)
  const eventDebounceRef = useRef<number | null>(null)
  const auxDebounceRef = useRef<number | null>(null)
  const earlierControllerRef = useRef<AbortController | null>(null)
  const earlierAnchorRef = useRef<{ element: HTMLDivElement | null; height: number; cursor: number } | null>(null)
  const turnRowsCacheRef = useRef<GroupTurnRowsCache | null>(null)
  if (turnRowsCacheRef.current === null) turnRowsCacheRef.current = new GroupTurnRowsCache()
  const refreshFileIndexRef = useRef<((options?: { force?: boolean }) => void) | null>(null)
  const refreshItemsRef = useRef<(() => void) | null>(null)
  const requestRoomRef = useRef<((options?: { shellOnly?: boolean }) => void) | null>(null)
  const runEarlierRefreshRef = useRef<(() => void) | null>(null)
  const scheduleEarlierRefreshRef = useRef<(() => void) | null>(null)
  const onGroupUpdatedRef = useRef(onGroupUpdated)
  onGroupUpdatedRef.current = onGroupUpdated
  const onGroupsChangedRef = useRef(onGroupsChanged)
  onGroupsChangedRef.current = onGroupsChanged

  const group = useMemo<BotGroup | null>(() => (
    shell === null
      ? null
      : mergedGroup(shell, transcript.posts, transcript.hasEarlier, transcript.beforeSequence)
  ), [shell, transcript.posts, transcript.hasEarlier, transcript.beforeSequence])
  groupRef.current = group
  if (shell !== null) shellRef.current = shell

  const persistWorkspace = useCallback(
    (tabs: GroupWorkspaceFileTabs, panel: GroupSidePanel | null): void => {
      writeGroupWorkspaceState(groupIdRef.current, { fileTabs: tabs, sidePanel: panel })
    },
    [],
  )

  const updateFileTabs = useCallback((
    updater: (current: GroupWorkspaceFileTabs) => GroupWorkspaceFileTabs,
  ): void => {
    const current = fileTabsRef.current
    const next = updater(current)
    if (next === current) return
    fileTabsRef.current = next
    setFileTabs(next)
    persistWorkspace(next, sidePanelRef.current)
  }, [persistWorkspace])

  const setSidePanelValue = useCallback((panel: GroupSidePanel | null): void => {
    if (panel !== null) lastSidePanelRef.current = panel
    const changed = sidePanelRef.current !== panel
    sidePanelRef.current = panel
    setSidePanel(panel)
    if (changed) persistWorkspace(fileTabsRef.current, panel)
  }, [persistWorkspace])

  const reconcileTabsForMembers = useCallback((members: readonly BotGroupMember[]): void => {
    const current = fileTabsRef.current
    const result = reconcileGroupFileTabs(current.open, current.activeKey, members)
    if (!result.changed) return
    updateFileTabs(() => ({ open: result.open, activeKey: result.activeKey }))
  }, [updateFileTabs])

  // Pinning scrollTop programmatically can fire a scroll event after virtual
  // rows re-measure; remember the layout size so that event is not mistaken
  // for the reader scrolling away from the bottom.
  function scrollToLatest(element: HTMLDivElement): void {
    element.scrollTop = element.scrollHeight
    layoutMetricsRef.current = {
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }
  }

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
    if (eventDebounceRef.current !== null) window.clearTimeout(eventDebounceRef.current)
    if (auxDebounceRef.current !== null) window.clearTimeout(auxDebounceRef.current)
    if (earlierRefreshTimerRef.current !== null) window.clearTimeout(earlierRefreshTimerRef.current)
    earlierControllerRef.current?.abort()
    earlierRefreshControllerRef.current?.abort()
    fileIndexAbortRef.current?.abort()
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
    setSidePanelValue(panel)
  }, [setSidePanelValue])

  const toggleSidePanel = useCallback((): void => {
    const current = sidePanelRef.current
    setSidePanelValue(current === null ? lastSidePanelRef.current : null)
  }, [setSidePanelValue])

  const loadFileIndex = useCallback((options: { force?: boolean } = {}): Promise<BotGroupFileEntry[]> => {
    const inFlight = fileIndexPromiseRef.current
    if (inFlight !== null) return inFlight
    const current = fileIndexRef.current
    const targetGroupId = groupId
    const recentAttempt = fileIndexLoadedAtRef.current > 0 &&
      Date.now() - fileIndexLoadedAtRef.current < FILE_INDEX_TTL_MS
    if (options.force !== true && recentAttempt) {
      return Promise.resolve(current.files)
    }
    const request = ++fileFetchSeqRef.current
    const controller = new AbortController()
    fileIndexAbortRef.current = controller
    setFileIndex((value) => ({ ...value, loading: true, error: null }))
    let promise: Promise<BotGroupFileEntry[]>
    const finish = (): void => {
      if (fileIndexAbortRef.current === controller) fileIndexAbortRef.current = null
      if (fileIndexPromiseRef.current === promise) fileIndexPromiseRef.current = null
    }
    const load = async (): Promise<BotGroupFileEntry[]> => {
      const files: BotGroupFileEntry[] = []
      let offset = 0
      for (let page = 0; page < 20; page += 1) {
        const result = await getBotGroupFileIndex(targetGroupId, {
          offset, limit: 5000, signal: controller.signal,
        })
        if (controller.signal.aborted || groupIdRef.current !== targetGroupId ||
          request !== fileFetchSeqRef.current) {
          return fileIndexRef.current.files
        }
        files.push(...result.files)
        offset += result.files.length
        if (!result.hasMore || result.files.length === 0) break
      }
      if (controller.signal.aborted || groupIdRef.current !== targetGroupId ||
        request !== fileFetchSeqRef.current) {
        return fileIndexRef.current.files
      }
      const next = { files, loading: false, error: null, loaded: true }
      fileIndexRef.current = next
      fileIndexLoadedAtRef.current = Date.now()
      setFileIndex(next)
      setSnapshotVersion((value) => value + 1)
      return files
    }
    promise = load().then(
      (files) => {
        finish()
        return files
      },
      (cause: unknown) => {
        finish()
        if (controller.signal.aborted || groupIdRef.current !== targetGroupId ||
          request !== fileFetchSeqRef.current) {
          return fileIndexRef.current.files
        }
        const next = {
          files: fileIndexRef.current.files,
          loading: false,
          loaded: false,
          error: describeGroupError(cause, t('The file index could not be loaded.'), t),
        }
        fileIndexRef.current = next
        // Failures do not start the TTL window: the next click/refresh retries.
        fileIndexLoadedAtRef.current = 0
        setFileIndex(next)
        return next.files
      },
    )
    fileIndexPromiseRef.current = promise
    return promise
  }, [groupId, t])

  const refreshFileIndex = useCallback((options: { force?: boolean } = {}): void => {
    void loadFileIndex(options)
  }, [loadFileIndex])
  refreshFileIndexRef.current = refreshFileIndex

  const refreshItems = useCallback((): void => {
    if (sidePanelRef.current !== 'items') return
    const targetGroupId = groupId
    const memberId = itemsMemberFilterRef.current
    const request = ++itemsFetchSeqRef.current
    setItemsLoading(true)
    void getBotGroupItems(targetGroupId, memberId === null ? {} : { memberId }).then(
      (result) => {
        if (groupIdRef.current !== targetGroupId || request !== itemsFetchSeqRef.current) return
        itemsRef.current = result
        setItems(result)
        setItemsLoading(false)
      },
      (cause: unknown) => {
        if (groupIdRef.current !== targetGroupId || request !== itemsFetchSeqRef.current) return
        setItemsLoading(false)
        setFeedback({
          tone: 'error',
          message: describeGroupError(cause, t('The room items could not be loaded.'), t),
        })
      },
    )
  }, [groupId, t])
  refreshItemsRef.current = refreshItems

  const refreshAux = useCallback((): void => {
    if (sidePanelRef.current === 'files') refreshFileIndexRef.current?.()
    refreshItemsRef.current?.()
  }, [])

  const scheduleAuxRefresh = useCallback((): void => {
    if (auxDebounceRef.current !== null) window.clearTimeout(auxDebounceRef.current)
    auxDebounceRef.current = window.setTimeout(() => {
      auxDebounceRef.current = null
      refreshAux()
    }, 800)
  }, [refreshAux])

  const runEarlierRefresh = useCallback((): void => {
    const currentGroup = groupRef.current
    const currentTranscript = transcriptRef.current
    const beforeSequence = latestPageBeforeSeqRef.current
    const oldestSequence = currentTranscript.posts[0]?.seq
    if (currentGroup === null || !currentTranscript.earlierLoaded ||
      beforeSequence === undefined || oldestSequence === undefined ||
      beforeSequence <= oldestSequence) {
      earlierRefreshPendingRef.current = false
      return
    }
    if (earlierRefreshRunningRef.current) {
      earlierRefreshQueuedRef.current = true
      return
    }
    earlierRefreshRunningRef.current = true
    const targetGroupId = currentGroup.id
    const controller = new AbortController()
    earlierRefreshControllerRef.current = controller
    const meta: GroupTranscriptMeta = {
      groupId: targetGroupId,
      ...(currentGroup.revision === undefined ? {} : { revision: currentGroup.revision }),
      membersKey: groupMembersKey(currentGroup.members),
    }
    const load = async (): Promise<void> => {
      let cursor = beforeSequence
      let pages = 0
      while (cursor > oldestSequence && pages < 200) {
        pages += 1
        const page = await getBotGroupTranscript(targetGroupId, {
          beforeSequence: cursor,
          limit: GROUP_TRANSCRIPT_PAGE_LIMIT,
          signal: controller.signal,
        })
        if (controller.signal.aborted || groupIdRef.current !== targetGroupId) return
        if (page.posts.length === 0) break
        // Only refresh the already-loaded range; the page may reach past its
        // oldest edge when boundaries shift, and those older posts must not be
        // silently inserted ahead of the retained Load-earlier frontier.
        const inRange = page.posts.filter((post) => post.seq >= oldestSequence)
        if (inRange.length > 0) dispatchTranscript({ type: 'merge', meta, posts: inRange })
        const nextCursor = page.beforeSequence ?? page.posts[0]?.seq
        if (nextCursor === undefined || nextCursor >= cursor) break
        cursor = nextCursor
        if (!page.hasEarlier) break
      }
      if (!controller.signal.aborted && groupIdRef.current === targetGroupId &&
        !earlierRefreshQueuedRef.current && earlierRefreshTimerRef.current === null) {
        earlierRefreshPendingRef.current = false
      }
    }
    void load().catch((cause: unknown) => {
      if (controller.signal.aborted || groupIdRef.current !== targetGroupId) return
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('Earlier messages could not be loaded.'), t),
      })
    }).finally(() => {
      if (earlierRefreshControllerRef.current === controller) {
        earlierRefreshControllerRef.current = null
        earlierRefreshRunningRef.current = false
      }
      if (groupIdRef.current === targetGroupId && earlierRefreshQueuedRef.current) {
        earlierRefreshQueuedRef.current = false
        scheduleEarlierRefreshRef.current?.()
      }
    })
  }, [t])
  runEarlierRefreshRef.current = runEarlierRefresh

  const scheduleEarlierRefresh = useCallback((): void => {
    if (earlierRefreshTimerRef.current !== null) {
      window.clearTimeout(earlierRefreshTimerRef.current)
    }
    earlierRefreshTimerRef.current = window.setTimeout(() => {
      earlierRefreshTimerRef.current = null
      runEarlierRefreshRef.current?.()
    }, GROUP_EARLIER_REFRESH_DEBOUNCE_MS)
  }, [])
  scheduleEarlierRefreshRef.current = scheduleEarlierRefresh

  const feed = useCallback((next: BotGroup, options: { shellOnly?: boolean } = {}): boolean => {
    const nextShell = shellFromSnapshot(next)
    const currentShell = shellRef.current
    const shellChanged = currentShell === null || currentShell.id !== nextShell.id ||
      !structuralValuesEqual(currentShell, nextShell)
    if (shellChanged) {
      shellRef.current = nextShell
      setShell(nextShell)
      setSnapshotVersion((value) => value + 1)
      reconcileTabsForMembers(nextShell.members)
    }
    if (options.shellOnly !== true) {
      const meta: GroupTranscriptMeta = {
        groupId: next.id,
        ...(next.revision === undefined ? {} : { revision: next.revision }),
        membersKey: groupMembersKey(nextShell.members),
      }
      const posts = next.posts ?? []
      const hasEarlier = next.hasEarlier ?? false
      const beforeSequence = next.beforeSequence ?? posts[0]?.seq
      latestPageBeforeSeqRef.current = beforeSequence
      transcriptSyncedVersionRef.current = next.transcriptVersion
      const previousTranscript = transcriptRef.current
      const nextMembersKey = groupMembersKey(nextShell.members)
      const membersChanged = previousTranscript.membersKey !== '' &&
        previousTranscript.membersKey !== nextMembersKey
      const windowReset = previousTranscript.posts.length > 0 && posts.length > 0 &&
        (membersChanged || !latestPageJoinsWindow(previousTranscript.posts, posts))
      dispatchTranscript({
        type: 'recent',
        meta,
        posts,
        hasEarlier,
        ...(beforeSequence === undefined ? {} : { beforeSequence }),
      })
      if (previousTranscript.earlierLoaded && !windowReset && posts.length > 0) {
        earlierRefreshPendingRef.current = true
        scheduleEarlierRefreshRef.current?.()
      } else if (!previousTranscript.earlierLoaded || windowReset || posts.length === 0) {
        // A gap reset discards older pages; no earlier-range refresh is needed.
        earlierRefreshPendingRef.current = false
      }
    }
    if (shellChanged) {
      const currentTranscript = transcriptRef.current
      const callbackGroup = mergedGroup(
        nextShell,
        options.shellOnly === true ? currentTranscript.posts : (next.posts ?? currentTranscript.posts),
        options.shellOnly === true ? currentTranscript.hasEarlier : (next.hasEarlier ?? false),
        options.shellOnly === true ? currentTranscript.beforeSequence : next.beforeSequence,
      )
      onGroupUpdatedRef.current?.(callbackGroup)
    }
    setPhase('ready')
    setMissing(false)
    setLoadError(null)
    return shellChanged
  }, [reconcileTabsForMembers])

  const requestRoom = useCallback((options: { shellOnly?: boolean } = {}): void => {
    const targetGroupId = groupId
    const request = ++fetchSeqRef.current
    const firstLoad = shellRef.current === null || shellRef.current.id !== targetGroupId
    if (firstLoad) {
      setPhase('loading')
      setLoadError(null)
    }
    void getBotGroup(
      targetGroupId,
      options.shellOnly === true ? { shell: true } : undefined,
    ).then(
      (result) => {
        if (groupIdRef.current !== targetGroupId || request !== fetchSeqRef.current) return
        const shellChanged = feed(result.group, { shellOnly: options.shellOnly === true })
        if (options.shellOnly === true) {
          // A lost group.changed event still shows up in the lightweight shell.
          // Fetch the bounded latest page once so the transcript converges; if
          // that follow-up failed, a remaining version mismatch retries it on
          // the next shell poll instead of stalling forever.
          const version = result.group.transcriptVersion
          const versionMismatch = version !== undefined &&
            version !== transcriptSyncedVersionRef.current
          if ((shellChanged || versionMismatch) && groupIdRef.current === targetGroupId) {
            if (sidePanelRef.current === 'files') refreshFileIndexRef.current?.()
            requestRoomRef.current?.()
          } else if (earlierRefreshPendingRef.current) {
            scheduleEarlierRefreshRef.current?.()
          }
        } else if (!firstLoad) {
          refreshItemsRef.current?.()
        }
      },
      (cause: unknown) => {
        if (groupIdRef.current !== targetGroupId || request !== fetchSeqRef.current) return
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
  }, [feed, groupId, t])
  requestRoomRef.current = requestRoom

  // Reset per-room UI state whenever the selected room changes.
  useEffect(() => {
    shellRef.current = null
    groupRef.current = null
    transcriptRef.current = emptyGroupTranscript(groupId)
    dispatchTranscript({ type: 'reset', groupId })
    setShell(null)
    setPhase('loading')
    setMissing(false)
    setLoadError(null)
    const restoredWorkspace = readGroupWorkspaceState(groupId)
    lastSidePanelRef.current = restoredWorkspace.sidePanel ?? 'items'
    sidePanelRef.current = restoredWorkspace.sidePanel
    setSidePanel(restoredWorkspace.sidePanel)
    fileTabsRef.current = restoredWorkspace.fileTabs
    setFileTabs(restoredWorkspace.fileTabs)
    setFeedback(null)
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
    setFileIndex({ files: [], loading: false, error: null, loaded: false })
    fileIndexRef.current = { files: [], loading: false, error: null, loaded: false }
    setItems(null)
    itemsRef.current = null
    setItemsLoading(false)
    earlierControllerRef.current?.abort()
    earlierControllerRef.current = null
    earlierAnchorRef.current = null
    earlierRefreshControllerRef.current?.abort()
    earlierRefreshControllerRef.current = null
    earlierRefreshRunningRef.current = false
    earlierRefreshQueuedRef.current = false
    earlierRefreshPendingRef.current = false
    transcriptSyncedVersionRef.current = undefined
    latestPageBeforeSeqRef.current = undefined
    if (earlierRefreshTimerRef.current !== null) {
      window.clearTimeout(earlierRefreshTimerRef.current)
      earlierRefreshTimerRef.current = null
    }
    fileIndexAbortRef.current?.abort()
    fileIndexAbortRef.current = null
    fileIndexPromiseRef.current = null
    fileIndexLoadedAtRef.current = 0
    fileFetchSeqRef.current += 1
    itemsFetchSeqRef.current += 1
    if (eventDebounceRef.current !== null) {
      window.clearTimeout(eventDebounceRef.current)
      eventDebounceRef.current = null
    }
    if (auxDebounceRef.current !== null) {
      window.clearTimeout(auxDebounceRef.current)
      auxDebounceRef.current = null
    }
    openMembersHandledRef.current = 0
    pinnedRef.current = true
    setPinned(true)
    const scroll = scrollRef.current
    if (scroll !== null) scrollToLatest(scroll)
  }, [groupId])

  // Drop member tabs for members who left the room and refresh surviving
  // member tabs from the latest member identity (name, host, bot).
  const groupMembers = group === null ? null : group.members
  useEffect(() => {
    if (groupMembers === null) return
    reconcileTabsForMembers(groupMembers)
  }, [groupMembers, reconcileTabsForMembers])

  // Initial load and manual retry.
  useEffect(() => {
    requestRoom()
  }, [loadNonce, requestRoom])

  const scheduleEventRefresh = useCallback((): void => {
    if (eventDebounceRef.current !== null) window.clearTimeout(eventDebounceRef.current)
    eventDebounceRef.current = window.setTimeout(() => {
      eventDebounceRef.current = null
      requestRoom()
    }, GROUP_EVENT_DEBOUNCE_MS)
    scheduleAuxRefresh()
  }, [requestRoom, scheduleAuxRefresh])

  const resyncRoom = useCallback((): void => {
    requestRoom()
    refreshAux()
  }, [refreshAux, requestRoom])

  const eventsConnected = useGroupEvents({
    enabled: !missing,
    currentGroupId: groupId,
    onGroupChanged: (changedId) => {
      if (changedId === groupId) scheduleEventRefresh()
    },
    onGroupsChanged: () => {
      onGroupsChangedRef.current?.()
    },
    onSync: () => {
      resyncRoom()
      onGroupsChangedRef.current?.()
    },
  })

  // Low-frequency safety polling: connected clients poll only the lightweight
  // shell; disconnected clients re-read the bounded latest page. Events drive
  // normal updates.
  useEffect(() => {
    if (missing) return
    const interval = eventsConnected ? GROUP_SHELL_POLL_MS : GROUP_DISCONNECTED_POLL_MS
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      requestRoom({ shellOnly: eventsConnected })
    }, interval)
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return
      resyncRoom()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [eventsConnected, missing, requestRoom, resyncRoom])

  // The file index loads on demand only while the Files panel is open; closing
  // the panel cancels any in-flight walk.
  useEffect(() => {
    if (phase !== 'ready' || sidePanel !== 'files') return
    void loadFileIndex({ force: true })
    return () => {
      if (fileIndexAbortRef.current !== null) {
        fileIndexAbortRef.current.abort()
        fileIndexAbortRef.current = null
        fileIndexPromiseRef.current = null
        fileFetchSeqRef.current += 1
        setFileIndex((value) => ({ ...value, loading: false }))
      }
    }
  }, [loadFileIndex, phase, sidePanel])

  // A member filter switches the server-side recent window; drop the previous
  // suite's rows so the loading state is honest while the filtered 8 load.
  useEffect(() => {
    setItems(null)
    itemsRef.current = null
  }, [itemsMemberFilter])

  // Items are loaded/changed while the Items panel is visible, including a
  // server-side member filter so each member keeps their own recent 8 turns.
  useEffect(() => {
    if (phase !== 'ready' || sidePanel !== 'items') return
    refreshItems()
  }, [itemsMemberFilter, phase, refreshItems, sidePanel])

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
    updateFileTabs((current) => {
      const exists = current.open.some((tab) => tab.key === key)
      if (exists && current.activeKey === key) return current
      return {
        open: exists
          ? current.open
          : [...current.open, { kind: 'group', key, path }],
        activeKey: key,
      }
    })
  }, [t, updateFileTabs])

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
    updateFileTabs((current) => {
      const existing = current.open.find((tab) => tab.key === key)
      if (existing !== undefined) {
        if (current.activeKey === key) return current
        return { open: current.open, activeKey: key }
      }
      return {
        open: [...current.open, {
          kind: 'member',
          key,
          path,
          memberId: member.id,
          memberName: member.name,
          hostId: member.hostId,
          botId: member.botId,
        }],
        activeKey: key,
      }
    })
  }, [t, updateFileTabs])

  const openMemberFile = useCallback((member: BotGroupMember, path: string): void => {
    openMemberTab({ id: member.id, name: member.name, hostId: member.botHostId, botId: member.botId }, path)
  }, [openMemberTab])

  // Chat/file links resolve inside the room workspace, or into a remote member's
  // workspace when the lazy file index attributes the path to that member.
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
    const targetGroupId = current.id
    const openWithEntries = (entries: readonly BotGroupFileEntry[]): void => {
      const latestGroup = groupRef.current
      if (latestGroup === null || latestGroup.id !== targetGroupId) return
      const activeMembers = new Set(latestGroup.members.map((member) => member.id))
      const entriesForPath = entries.filter((entry) => entry.path === path)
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
        const member = latestGroup.members.find((candidate) => candidate.id === memberId)
        if (member !== undefined) {
          openMemberFile(member, path)
          return
        }
      }
      openGroupFile(path)
    }
    const index = fileIndexRef.current
    if (index.loaded) {
      openWithEntries(index.files)
      if (Date.now() - fileIndexLoadedAtRef.current >= FILE_INDEX_TTL_MS) {
        void loadFileIndex()
      }
      return
    }
    // The index is needed to attribute remote-member links. Resolve after the
    // bounded index load settles, falling back to the shared room workspace if
    // it fails or the path has no member attribution.
    void loadFileIndex().then((files) => {
      if (groupIdRef.current === targetGroupId) openWithEntries(files)
    })
  }, [loadFileIndex, openGroupFile, openMemberFile, t])

  const refuseFileLink = useCallback((rawPath: string): void => {
    setFeedback({
      tone: 'error',
      message: t('{path} isn’t in this room’s workspace.', { path: rawPath }),
    })
  }, [t])

  function closeFileTab(key: string): void {
    updateFileTabs((current) => {
      if (!current.open.some((tab) => tab.key === key)) return current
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
      dispatchTranscript({ type: 'optimistic-remove', id: temp.id })
      feed(result.group)
      return true
    } catch (cause) {
      const message = describeGroupError(cause, t('The post could not be sent.'), t)
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        // A rejected post (for example a /compact without an audience) keeps
        // the composer draft and staged attachments so it can be fixed.
        dispatchTranscript({ type: 'optimistic-remove', id: temp.id })
        for (const id of temp.attachmentIds ?? []) forgetOptimisticGroupAttachment(id)
        setFeedback({ tone: 'error', message })
        return false
      }
      dispatchTranscript({
        type: 'optimistic-update', id: temp.id, patch: { state: 'failed', error: message },
      })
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
    dispatchTranscript({ type: 'optimistic-add', post: temp })
    return submitOptimisticPost(temp)
  }

  async function retryOptimisticPost(post: BotGroupOptimisticPost): Promise<void> {
    dispatchTranscript({
      type: 'optimistic-update', id: post.id, patch: { state: 'sending', error: undefined },
    })
    await submitOptimisticPost({ ...post, state: 'sending', error: undefined })
  }

  function discardOptimisticPost(post: BotGroupOptimisticPost): void {
    for (const id of post.attachmentIds ?? []) forgetOptimisticGroupAttachment(id)
    dispatchTranscript({ type: 'optimistic-remove', id: post.id })
  }

  async function retryTurn(turn: BotGroupTurn): Promise<void> {
    if (retryingTurnId !== null) return
    setRetryingTurnId(turn.id)
    setFeedback(null)
    try {
      const result = await retryBotGroupTurn(groupId, turn.id)
      feed(result.group)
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
      resyncRoom()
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
      feed(result.group)
    } catch (cause) {
      resyncRoom()
      throw new Error(describeGroupError(cause, t('The response could not be sent.'), t))
    }
  }

  async function stopRoom(): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await stopBotGroup(current.id)
      feed(result.group)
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
      feed(result.group)
      if (memberName !== undefined && memberName !== '') {
        showToast(t('Stopped {name}', { name: memberName }))
      }
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The member could not be stopped.'), t),
      })
      resyncRoom()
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
      feed(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('Queued posts could not be resumed.'), t),
      })
      resyncRoom()
    }
  }

  async function steerQueuedTurn(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await steerBotGroupTurn(current.id, turnId)
      feed(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('This message could not be steered into the running turn.'), t),
      })
      resyncRoom()
    }
  }

  async function sendQueuedTurnNow(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await sendBotGroupTurnNow(current.id, turnId)
      feed(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The member is busy — stop or wait for the current turn first.'), t),
      })
      resyncRoom()
    }
  }

  async function editQueuedTurn(turnId: string, text: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await updateBotGroupQueuedTurn(current.id, turnId, text)
      feed(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The queued message could not be updated.'), t),
      })
      resyncRoom()
    }
  }

  async function deleteQueuedTurn(turnId: string): Promise<void> {
    const current = groupRef.current
    if (current === null) return
    setFeedback(null)
    try {
      const result = await deleteBotGroupQueuedTurn(current.id, turnId)
      feed(result.group)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The queued message could not be removed.'), t),
      })
      resyncRoom()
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
    const active = groupHasActiveTurns(current) || current.pendingRequests.length > 0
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
      feed(result.group)
      setRemoveTarget(null)
      showToast(t('Removed {name} from {room}', { name: target.name, room: result.group.name }))
    } catch (cause) {
      setRemoveError(describeGroupError(cause, t('The member could not be removed.'), t))
      resyncRoom()
    } finally {
      setRemoveBusy(false)
    }
  }

  function mentionMember(member: BotGroupMember): void {
    updateFileTabs((current) => (current.activeKey === null ? current : { ...current, activeKey: null }))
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
      feed(result.group)
      return true
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeGroupError(cause, t('The reply settings could not be updated.'), t),
      })
      resyncRoom()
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
      feed(result.group)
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

  const earlierInFlightRef = useRef(false)
  const loadEarlier = useCallback((): void => {
    const currentGroup = groupRef.current
    const currentTranscript = transcriptRef.current
    if (currentGroup === null || earlierInFlightRef.current ||
      currentTranscript.loadingEarlier || !currentTranscript.hasEarlier) return
    const cursor = currentTranscript.posts[0]?.seq
    if (cursor === undefined) return
    earlierControllerRef.current?.abort()
    const controller = new AbortController()
    earlierControllerRef.current = controller
    earlierInFlightRef.current = true
    const element = scrollRef.current
    earlierAnchorRef.current = { element, height: element?.scrollHeight ?? 0, cursor }
    const meta: GroupTranscriptMeta = {
      groupId: currentGroup.id,
      ...(currentGroup.revision === undefined ? {} : { revision: currentGroup.revision }),
      membersKey: groupMembersKey(currentGroup.members),
    }
    dispatchTranscript({ type: 'earlier-start', meta, cursor })
    void getBotGroupTranscript(currentGroup.id, {
      beforeSequence: cursor,
      limit: GROUP_TRANSCRIPT_PAGE_LIMIT,
      signal: controller.signal,
    }).then((page) => {
      earlierInFlightRef.current = false
      if (controller.signal.aborted || groupRef.current?.id !== currentGroup.id) return
      dispatchTranscript({
        type: 'earlier',
        meta,
        cursor,
        posts: page.posts,
        hasEarlier: page.hasEarlier,
        ...(page.beforeSequence === undefined ? {} : { beforeSequence: page.beforeSequence }),
      })
    }, (cause: unknown) => {
      earlierInFlightRef.current = false
      if (controller.signal.aborted || groupRef.current?.id !== currentGroup.id) return
      dispatchTranscript({
        type: 'earlier-error',
        meta,
        cursor,
        error: describeGroupError(cause, t('Earlier messages could not be loaded.'), t),
      })
    })
  }, [t])
  const loadEarlierRef = useRef(loadEarlier)
  loadEarlierRef.current = loadEarlier

  useLayoutEffect(() => {
    const anchor = earlierAnchorRef.current
    if (anchor === null) return
    if (transcript.loadingEarlier) return
    earlierAnchorRef.current = null
    if (transcript.earlierError !== null) return
    const element = scrollRef.current ?? anchor.element
    if (element === null) return
    const firstSeq = transcript.posts[0]?.seq
    if (firstSeq !== undefined && firstSeq < anchor.cursor) {
      element.scrollTop += element.scrollHeight - anchor.height
    }
  }, [transcript.earlierError, transcript.loadingEarlier, transcript.posts])

  // Keep stable callback identities so only the affected turn rows re-render
  // while seats stream deltas.
  const transcriptHandlerRef = useRef<{
    retryTurn: (turn: BotGroupTurn) => void
    stopTurn: (turn: BotGroupTurn) => void
    replyToTurn: (turn: BotGroupTurn) => void
    retryPost: (post: BotGroupOptimisticPost) => void
    discardPost: (post: BotGroupOptimisticPost) => void
    openWorker?: (worker: BotGroupWorker) => void
    stopWorker: (worker: BotGroupWorker) => void
    openSubagent: (memberId: string, agentId: string) => void
  } | null>(null)
  transcriptHandlerRef.current = {
    retryTurn: (turn) => { void retryTurn(turn) },
    stopTurn: (turn) => { void stopMember(turn.memberId, turn.memberName) },
    replyToTurn,
    retryPost: (post) => { void retryOptimisticPost(post) },
    discardPost: discardOptimisticPost,
    ...(onOpenWorker === undefined
      ? {}
      : { openWorker: (worker: BotGroupWorker) => { void openWorker(worker) } }),
    stopWorker: (worker) => { void stopWorker(worker) },
    openSubagent: openGroupSubagent,
  }
  const transcriptHandlers = useMemo(() => ({
    onRetryTurn: (turn: BotGroupTurn) => transcriptHandlerRef.current?.retryTurn(turn),
    onStopTurn: (turn: BotGroupTurn) => transcriptHandlerRef.current?.stopTurn(turn),
    onReplyToTurn: (turn: BotGroupTurn) => transcriptHandlerRef.current?.replyToTurn(turn),
    onRetryPost: (post: BotGroupOptimisticPost) => transcriptHandlerRef.current?.retryPost(post),
    onDiscardPost: (post: BotGroupOptimisticPost) => transcriptHandlerRef.current?.discardPost(post),
    onOpenWorker: onOpenWorker === undefined
      ? undefined
      : (worker: BotGroupWorker) => transcriptHandlerRef.current?.openWorker?.(worker),
    onStopWorker: (worker: BotGroupWorker) => transcriptHandlerRef.current?.stopWorker(worker),
    onOpenSubagent: (memberId: string, agentId: string) => (
      transcriptHandlerRef.current?.openSubagent(memberId, agentId)
    ),
  }), [onOpenWorker])

  const onScroll = useCallback((): void => {
    const element = scrollRef.current
    if (element === null) return
    const metrics = { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }
    const previous = layoutMetricsRef.current
    const layoutChanged = previous !== null && previous.scrollHeight > 0 && previous.clientHeight > 0 &&
      (Math.abs(metrics.scrollHeight - previous.scrollHeight) > 1 ||
        Math.abs(metrics.clientHeight - previous.clientHeight) > 1)
    layoutMetricsRef.current = metrics
    const distance = metrics.scrollHeight - element.scrollTop - metrics.clientHeight
    if (pinnedRef.current && layoutChanged) {
      if (distance > 1) scrollToLatest(element)
      pinnedRef.current = true
      setPinned(true)
      return
    }
    const nextPinned = distance <= 90
    pinnedRef.current = nextPinned
    setPinned(nextPinned)
    const current = transcriptRef.current
    if (!nextPinned && element.scrollTop <= 160 && current.hasEarlier &&
      !current.loadingEarlier && current.earlierError === null) {
      loadEarlierRef.current()
    }
  }, [])

  const jumpToLatest = useCallback((): void => {
    pinnedRef.current = true
    setPinned(true)
    const element = scrollRef.current
    if (element !== null) scrollToLatest(element)
  }, [])

  useEffect(() => {
    if (!pinnedRef.current) return
    const scroll = scrollRef.current
    if (scroll === null) return
    scrollToLatest(scroll)
    const frame = window.requestAnimationFrame(() => {
      if (pinnedRef.current && scrollRef.current !== null) {
        scrollToLatest(scrollRef.current)
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [transcript.optimistic, transcript.posts, scrollNode])

  // Paced text and live rows grow without a snapshot change; keep a pinned
  // transcript at the bottom while they reveal. Deferring the pin to the next
  // animation frame avoids ResizeObserver notification loops.
  useEffect(() => {
    if (phase !== 'ready' || transcriptNode === null || scrollNode === null) return
    if (typeof ResizeObserver === 'undefined') return
    let pinFrame: number | null = null
    const observer = new ResizeObserver(() => {
      if (!pinnedRef.current || scrollNode.clientHeight === 0) return
      if (pinFrame !== null) return
      pinFrame = window.requestAnimationFrame(() => {
        pinFrame = null
        if (!pinnedRef.current || scrollNode.clientHeight === 0) return
        const current = transcriptRef.current
        if (current.loadingEarlier) return
        const distance = scrollNode.scrollHeight - scrollNode.scrollTop - scrollNode.clientHeight
        if (distance > 1) scrollToLatest(scrollNode)
      })
    })
    observer.observe(transcriptNode)
    observer.observe(scrollNode)
    return () => {
      if (pinFrame !== null) window.cancelAnimationFrame(pinFrame)
      observer.disconnect()
    }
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
            onSelectChat={() => updateFileTabs((current) => (
              current.activeKey === null ? current : { ...current, activeKey: null }
            ))}
            onSelectTab={(key) => updateFileTabs((current) => (
              current.activeKey === key ? current : { ...current, activeKey: key }
            ))}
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
                      {scrollNode === null ? null : (
                        <BotGroupTranscript
                          group={group}
                          seats={seats}
                          optimisticPosts={transcript.optimistic}
                          retryingTurnId={retryingTurnId}
                          stoppingTurnId={stoppingMemberId}
                          scrollElement={scrollNode}
                          loadingEarlier={transcript.loadingEarlier}
                          earlierError={transcript.earlierError}
                          onLoadEarlier={loadEarlier}
                          onOpenFileLink={openFileLink}
                          onRefuseFileLink={refuseFileLink}
                          stoppingWorkerId={stoppingWorkerId}
                          turnRowsCache={turnRowsCacheRef.current}
                          {...transcriptHandlers}
                        />
                      )}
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
                  {...(items === null ? {} : { items })}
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
                  visible={activeTab === null && !subagentOpen}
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
          onClose={() => setSidePanelValue(null)}
          closeLabel={t('Close side panel')}
          resizeLabel={t('Resize sidebar')}
          widthKey="icode.group.sidebarWidth"
          content={{
            items: (
              <BotGroupActivityPanel
                group={group}
                seats={seats}
                {...(items === null ? {} : { items })}
                loading={itemsLoading}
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
                files={fileIndex.files}
                indexError={fileIndex.error}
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
        onGroupUpdated={(updated) => feed(updated)}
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

