import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Dialog } from './components/ui'
import { HostTree, type HostTreeApi } from '@shared/workbench/HostTree'
import { InspectorPane, type InspectorMode } from '@shared/workbench/InspectorPane'
import {
  hostKey,
  repoKey,
  selectionKey,
  sessionKey,
  worktreeKey,
  type SessionActionKind,
  type SessionSelection,
  type WorkbenchSelection,
} from '@shared/workbench/tree-model'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { BotWorker } from '@shared/client/types/worker'
import type { BotGroup, BotGroupMember, BotGroupSummary, BotGroupWorker } from '@shared/client/types/group'
import { workerHasSession } from '@shared/bot/worker-status'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { listProviders } from '@shared/client/api/providers'
import { listHosts, revokeHost } from '@shared/client/api/hosts'
import { deleteBot } from '@shared/client/api/bots'
import { deleteBotGroup, renameBotGroup, stopBotGroup } from '@shared/client/api/groups'
import { removeSession } from '@shared/client/api/sessions'
import { ApiError } from '@shared/client/api/client'
import { describeSessionActionError, runSessionLifecycle } from '@shared/session/session-lifecycle'
import type { SessionStatusAction } from '@shared/session/SessionStatusView'
import { WorkspaceSurface } from '@shared/workbench/WorkspaceSurface'
import { activeTab, type OpenDiffInput, type SessionTabIdentity, type WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { useWorkspaceTabs } from '@shared/workbench/use-workspace-tabs'
import {
  bufferKey,
  fileBuffers,
  isBufferDirty,
} from '@shared/workbench/files/file-buffers'
import { invalidateFileIndex } from '@shared/files/quick-open'
import {
  FilesWatchController,
  type FilesSyncReason,
  type FilesWatchBatch,
} from '@shared/workbench/files/files-watch-controller'
import type { FileTreeSync } from '@shared/workbench/files/file-tree-sync'
import { getWorktreeStatusStore } from '@shared/workbench/worktree-status-store'
import { getMeta, type UpdatePolicyView } from '@shared/client/api/meta'
import { FileImportController } from '@shared/workbench/files/file-import-controller'
import { parentPathOf } from '@shared/workbench/files/file-paths'
import { useT } from './i18n'
import { QuickOpenDialog } from '@shared/workbench/files/QuickOpenDialog'
import { HotExitKeeper } from '@shared/workbench/files/HotExitKeeper'
import type { HistoryFocus } from '@shared/workbench/files/HistoryPanel'
import type { RestorableFileTabs } from '@shared/workbench/workspace-tabs'
import { TitleBar } from './TitleBar'
import { GearIcon } from './components/GearIcon'
import { BellIcon, PanelLeftIcon, PanelRightIcon, SessionIcon } from '@shared/workbench/icons'
import { AttentionDrawer } from '@shared/workbench/AttentionDrawer'
import type { AttentionActions, AttentionItem } from '@shared/workbench/attention'
import { ProvidersDialog } from './ProvidersDialog'
import { SettingsPage } from './SettingsPage'
import { CommandPalette, type CommandAction } from './CommandPalette'
import { useUpdates } from './use-updates'
import { useRuntimeInfo } from './useRuntimeInfo'
import { FirstBootSummaryDialog } from './FirstBootSummaryDialog'
import {
  acknowledgeContinuity,
  getContinuity,
  markContinuitySummaryShown,
  type ContinuityState,
} from '@shared/client/api/continuity'
import { BotSidebar } from './BotSidebar'
import { BotWorkspace } from './BotWorkspace'
import { removeBotWorkspaceState, removeGroupWorkspaceState } from './bot-workspace-state'
import { BotSettingsPage } from './BotSettingsPage'
import { NewBotDialog } from './NewBotDialog'
import { DeleteBotDialog } from './DeleteBotDialog'
import { NewGroupDialog } from './NewGroupDialog'
import { BotGroupWorkspace } from './group/BotGroupWorkspace'
import { DeleteGroupDialog, RenameGroupDialog, type GroupNameTarget } from './group/GroupDialogs'
import { groupSummaryFromSnapshot } from './group/format'
import { describeGroupError } from './group/form'
import { useBotDirectory, type BotEntry } from './use-bot-directory'
import { describeBotError } from './bot/form'

const RAIL_MIN_WIDTH = 220
const RAIL_MAX_WIDTH = 420
const RAIL_DEFAULT_WIDTH = 280
const RAIL_WIDE_DEFAULT_WIDTH = 320
const RAIL_WIDE_BREAKPOINT = 2000
const RAIL_WIDTH_KEY = 'icode.web.railWidth'
const BOTS_HEIGHT_KEY = 'icode.web.sidebarBotsHeight'
const BOTS_MIN_HEIGHT = 64

function clampRailWidth(next: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, Math.round(next)))
}

function defaultRailWidth(): number {
  if (typeof window !== 'undefined' && window.innerWidth >= RAIL_WIDE_BREAKPOINT) {
    return RAIL_WIDE_DEFAULT_WIDTH
  }
  return RAIL_DEFAULT_WIDTH
}

function readRailWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(RAIL_WIDTH_KEY))
    if (Number.isFinite(stored) && stored > 0) return clampRailWidth(stored)
  } catch {
    // Per-browser layout preference only.
  }
  return defaultRailWidth()
}

function readBotsHeight(): number | null {
  try {
    const stored = Number(window.localStorage.getItem(BOTS_HEIGHT_KEY))
    if (Number.isFinite(stored) && stored >= BOTS_MIN_HEIGHT) return Math.round(stored)
  } catch {
    // Per-browser layout preference only.
  }
  return null
}

export function DesktopWorkbench() {
  const t = useT()
  const updates = useUpdates()
  const runtimeInfo = useRuntimeInfo()
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [providersOpen, setProvidersOpen] = useState(false)
  const [providerOptions, setProviderOptions] = useState<{ harness?: string; startAdding?: boolean }>({})
  const [settingsRefresh, setSettingsRefresh] = useState(0)
  const [commandOpen, setCommandOpen] = useState(false)
  const [providerHostId, setProviderHostId] = useState<string | null>(null)
  const [wslAddNonce, setWslAddNonce] = useState(0)
  const [activeSelection, setActiveSelection] = useState<WorkbenchSelection | null>(null)
  const [firstBootState, setFirstBootState] = useState<ContinuityState | null>(null)
  const [requiredUpdate, setRequiredUpdate] = useState<UpdatePolicyView | null>(null)
  const [firstBootBusy, setFirstBootBusy] = useState(false)
  const [firstBootError, setFirstBootError] = useState<string | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [railOpen, setRailOpen] = useState(true)
  const [inspectorOpen, setInspectorOpen] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true
    }
    return window.matchMedia('(min-width: 1280px)').matches
  })
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>('changes')
  const [historyFocus, setHistoryFocus] = useState<HistoryFocus | null>(null)
  const historyNonce = useRef(0)
  const [inspectorClosing, setInspectorClosing] = useState(false)
  const inspectorCloseTimer = useRef<number | null>(null)
  const [pendingClose, setPendingClose] = useState<{
    worktreeKey: string
    tabKey: string
    bufferKey: string
    path: string
  } | null>(null)
  const [closeSaving, setCloseSaving] = useState(false)
  const [closeError, setCloseError] = useState<string | null>(null)
  const [treeRoots, setTreeRoots] = useState<string[]>([])
  const [quickOpen, setQuickOpen] = useState(false)
  const [globalSaveNotice, setGlobalSaveNotice] = useState<string | null>(null)
  const [diffRevision, setDiffRevision] = useState(0)
  const watchRef = useRef<FilesWatchController | null>(null)
  const treeSyncRef = useRef<FileTreeSync | null>(null)
  const watchBatchBufferRef = useRef<{ paths: Set<string>; rescan: boolean }>({
    paths: new Set(),
    rescan: false,
  })
  const watchBatchTimerRef = useRef<number | null>(null)
  const watchPollInFlightRef = useRef(false)
  const watchIdentityRef = useRef('')
  const importControllerRef = useRef<FileImportController | null>(null)
  if (importControllerRef.current === null) importControllerRef.current = new FileImportController()
  const importController = importControllerRef.current
  const activeSelectionKind = activeSelection?.kind ?? null
  useEffect(() => {
    // Host and repository rows have no worktree file scope; show their
    // Inspector context instead of an empty worktree tab.
    if (activeSelectionKind === 'host' || activeSelectionKind === 'repo') {
      setInspectorMode('context')
    } else if (activeSelectionKind === 'worktree' || activeSelectionKind === 'session') {
      setInspectorMode((current) => (current === 'context' ? 'changes' : current))
    }
  }, [activeSelectionKind])
  useEffect(() => {
    let cancelled = false
    const load = () => {
      getMeta()
        .then((meta) => {
          if (!cancelled) setRequiredUpdate(meta.update?.restricted === true ? meta.update : null)
        })
        .catch(() => undefined)
    }
    load()
    const timer = window.setInterval(load, 15000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    getContinuity()
      .then((result) => {
        if (cancelled) return
        if (result.needsSummary && result.continuity !== null) {
          setFirstBootState(result.continuity)
          void markContinuitySummaryShown().catch(() => undefined)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => () => { importController.dispose() }, [importController])
  useEffect(() => {
    const openVoiceSettings = (): void => {
      setCommandOpen(false)
      setProvidersOpen(false)
      setBotView(null)
      setGroupView(null)
      setSettingsOpen(true)
    }
    window.addEventListener('icode:open-voice-settings', openVoiceSettings)
    return () => window.removeEventListener('icode:open-voice-settings', openVoiceSettings)
  }, [])
  const hostTreeApiRef = useRef<HostTreeApi | null>(null)
  const attentionActionsRef = useRef<AttentionActions | null>(null)
  const railDrag = useRef<{ startX: number; startWidth: number } | null>(null)
  const botsSectionRef = useRef<HTMLDivElement | null>(null)
  const botsSplitDrag = useRef<{ startY: number; startHeight: number } | null>(null)
  const [attentionItems, setAttentionItems] = useState<AttentionItem[]>([])
  const [attentionOpen, setAttentionOpen] = useState(false)
  const [railWidth, setRailWidth] = useState(readRailWidth)
  const [botsHeight, setBotsHeight] = useState<number | null>(readBotsHeight)
  const botsHeightRef = useRef(botsHeight)
  botsHeightRef.current = botsHeight
  const workspace = useWorkspaceTabs()
  const [sessionActionPending, setSessionActionPending] = useState<{
    sessionId: string
    action: SessionActionKind | 'close'
  } | null>(null)
  const [sessionFeedback, setSessionFeedback] = useState<{
    tone: 'info' | 'error'
    message: string
  } | null>(null)
  const [sessionRemoval, setSessionRemoval] = useState<{
    identity: SessionTabIdentity
    title: string
  } | null>(null)
  const [sessionRemovalError, setSessionRemovalError] = useState<string | null>(null)
  const [sessionRemoving, setSessionRemoving] = useState(false)
  const bots = useBotDirectory()
  const [botView, setBotView] = useState<{
    hostId: string
    botId: string
    settings: boolean
  } | null>(null)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const [botRemoval, setBotRemoval] = useState<BotEntry | null>(null)
  const [botRemoving, setBotRemoving] = useState(false)
  const [botRemovalError, setBotRemovalError] = useState<string | null>(null)
  const [groupView, setGroupView] = useState<{ groupId: string } | null>(null)
  const [groupMembersSignal, setGroupMembersSignal] = useState(0)
  const [newGroupOpen, setNewGroupOpen] = useState(false)
  const [groupRename, setGroupRename] = useState<GroupNameTarget | null>(null)
  const [groupRenameBusy, setGroupRenameBusy] = useState(false)
  const [groupRenameError, setGroupRenameError] = useState<string | null>(null)
  const [groupRemoval, setGroupRemoval] = useState<GroupNameTarget | null>(null)
  const [groupRemoving, setGroupRemoving] = useState(false)
  const [groupRemovalError, setGroupRemovalError] = useState<string | null>(null)

  const workspacePaneOpen = botView !== null || groupView !== null
  const selectedBotEntry = botView === null
    ? null
    : bots.entries.find((entry) => (
        entry.host.id === botView.hostId && entry.bot.id === botView.botId
      )) ?? null

  const needsYou = attentionItems.filter((item) => item.tone !== 'success')
  const finished = attentionItems.filter((item) => item.tone === 'success')
  const closeAttention = useCallback((): void => setAttentionOpen(false), [])
  const openAttentionItem = useCallback((item: AttentionItem): void => {
    setAttentionOpen(false)
    void attentionActionsRef.current?.open(item)
  }, [])
  const dismissAttentionItem = useCallback((item: AttentionItem): void => {
    void attentionActionsRef.current?.dismiss(item)
  }, [])

  const watchTab = activeTab(workspace.state)
  const watchIdentity = watchTab?.kind === 'file'
    ? {
        hostId: watchTab.hostId,
        repoId: watchTab.repoId,
        worktreeId: watchTab.worktreeId,
      }
    : activeSelection !== null &&
        (activeSelection.kind === 'session' || activeSelection.kind === 'worktree')
      ? {
          hostId: activeSelection.host.id,
          repoId: activeSelection.repo.id,
          worktreeId: activeSelection.worktree.id,
        }
      : null
  const watchHostId = watchIdentity?.hostId ?? ''
  const watchRepoId = watchIdentity?.repoId ?? ''
  const watchWorktreeId = watchIdentity?.worktreeId ?? ''
  const watchIdentityKey = watchHostId === ''
    ? ''
    : `${watchHostId}\u0000${watchRepoId}\u0000${watchWorktreeId}`
  watchIdentityRef.current = watchIdentityKey
  const openFileParents = watchIdentity === null
    ? []
    : Object.values(workspace.state.worktrees).flatMap((entry) =>
        entry.tabs.flatMap((tab) =>
          tab.kind === 'file' &&
          tab.hostId === watchIdentity.hostId &&
          tab.repoId === watchIdentity.repoId &&
          tab.worktreeId === watchIdentity.worktreeId
            ? [parentPathOf(tab.path)]
            : []))
  const watchRoots = [...new Set([...treeRoots, ...openFileParents])]
  const watchRootsKey = watchRoots.join('\u0000')
  const invalidateWatchStatus = useCallback((immediate = false): void => {
    if (watchHostId === '') return
    getWorktreeStatusStore().invalidate(
      { hostId: watchHostId, worktreeId: watchWorktreeId },
      { immediate },
    )
  }, [watchHostId, watchWorktreeId])

  const syncFiles = useCallback((): void => {
    if (watchHostId === '') return
    void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId)
    treeSyncRef.current?.refreshAll()
    invalidateFileIndex(watchHostId, watchWorktreeId)
    setDiffRevision((current) => current + 1)
    invalidateWatchStatus()
  }, [invalidateWatchStatus, watchHostId, watchRepoId, watchWorktreeId])

  const runWatchSideEffects = useCallback((
    paths: readonly string[],
    rescan: boolean,
  ): void => {
    if (watchHostId === '') return
    if (rescan) {
      void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId)
    } else {
      void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId, { paths })
    }
    invalidateFileIndex(watchHostId, watchWorktreeId)
    setDiffRevision((current) => current + 1)
    // FileTree invalidates the shared status store itself when it is mounted;
    // only cover selections without a mounted tree.
    if (treeSyncRef.current === null) invalidateWatchStatus()
  }, [invalidateWatchStatus, watchHostId, watchRepoId, watchWorktreeId])

  const flushWatchSideEffects = useCallback((): void => {
    watchBatchTimerRef.current = null
    const buffered = watchBatchBufferRef.current
    watchBatchBufferRef.current = { paths: new Set(), rescan: false }
    if (!buffered.rescan && buffered.paths.size === 0) return
    runWatchSideEffects([...buffered.paths], buffered.rescan)
  }, [runWatchSideEffects])

  const handleWatchBatch = useCallback((batch: FilesWatchBatch): void => {
    if (watchHostId === '') return
    // The tree coalesces its own directory refresh; side effects are coalesced
    // here so a burst never repeats buffer reconciliation or diff refreshes.
    treeSyncRef.current?.applyWatchBatch(batch)
    if (batch.rescan) watchBatchBufferRef.current.rescan = true
    for (const path of batch.paths) {
      if (path !== '') watchBatchBufferRef.current.paths.add(path)
    }
    if (!watchBatchBufferRef.current.rescan && watchBatchBufferRef.current.paths.size === 0) {
      return
    }
    if (watchBatchTimerRef.current !== null) window.clearTimeout(watchBatchTimerRef.current)
    watchBatchTimerRef.current = window.setTimeout(flushWatchSideEffects, 120)
  }, [flushWatchSideEffects, watchHostId])

  const handleWatchSync = useCallback((reason: FilesSyncReason = 'reconnect'): void => {
    if (watchHostId === '') return
    if (reason === 'connect') {
      // The first connection keeps fresh cached directories; only stale or
      // missing listings and open buffers are revalidated.
      treeSyncRef.current?.watchConnected()
      void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId)
      return
    }
    syncFiles()
  }, [syncFiles, watchHostId, watchRepoId, watchWorktreeId])

  const handleWatchPoll = useCallback((): void => {
    if (watchHostId === '' || watchPollInFlightRef.current) return
    const sync = treeSyncRef.current
    if (sync === null) return
    const identityAtStart = watchIdentityKey
    watchPollInFlightRef.current = true
    void sync.pollReconcile()
      .then((changed) => {
        if (watchHostId === '' || changed.length === 0) return
        // A worktree switch makes the late probe irrelevant.
        if (watchIdentityRef.current !== identityAtStart) return
        runWatchSideEffects(changed, false)
      })
      .catch(() => undefined)
      .finally(() => {
        if (watchIdentityRef.current === identityAtStart) {
          watchPollInFlightRef.current = false
        }
      })
  }, [runWatchSideEffects, watchHostId, watchIdentityKey])

  useEffect(() => {
    if (watchHostId === '') {
      return
    }
    const controller = new FilesWatchController({
      hostId: watchHostId,
      worktreeId: watchWorktreeId,
      onEvent: handleWatchBatch,
      onSync: handleWatchSync,
      onPoll: handleWatchPoll,
    })
    watchRef.current = controller
    controller.start()
    return () => {
      controller.stop()
      watchRef.current = null
      if (watchBatchTimerRef.current !== null) {
        window.clearTimeout(watchBatchTimerRef.current)
        watchBatchTimerRef.current = null
      }
      watchBatchBufferRef.current = { paths: new Set(), rescan: false }
      watchPollInFlightRef.current = false
    }
  }, [handleWatchBatch, handleWatchPoll, handleWatchSync, watchHostId, watchWorktreeId])

  useEffect(() => {
    watchRef.current?.setRoots(watchRoots)
    // The root key is the stable identity of the watched directory set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchRootsKey])

  const handleTreeSyncReady = useCallback((sync: FileTreeSync | null): void => {
    treeSyncRef.current = sync
  }, [])

  const handleOpenTerminal = useCallback((identity: {
    hostId: string
    repoId: string
    worktreeId: string
  }, cwd: string): void => {
    const open = hostTreeApiRef.current?.openTerminal
    if (open === undefined) {
      setSessionFeedback({ tone: 'error', message: t('The terminal could not be opened.') })
      return
    }
    setSessionFeedback(null)
    void open(identity, cwd).catch((cause: unknown) => {
      setSessionFeedback({
        tone: 'error',
        message: cause instanceof ApiError
          ? cause.message
          : cause instanceof Error && cause.message !== ''
            ? cause.message
            : t('The terminal could not be opened.'),
      })
    })
  }, [t])

  const handleRevealInOs = useCallback((absolutePath: string): void => {
    void window.icodeShell?.files.revealInOs(absolutePath).then((result) => {
      if (result?.ok === false) {
        setSessionFeedback({ tone: 'error', message: t('Could not reveal this item in the system file manager.') })
      }
    }).catch(() => {
      setSessionFeedback({ tone: 'error', message: t('Could not reveal this item in the system file manager.') })
    })
  }, [t])

  const handleOpenPath = useCallback((absolutePath: string): void => {
    void window.icodeShell?.files.openPath(absolutePath).then((result) => {
      if (result?.ok === false) {
        setSessionFeedback({ tone: 'error', message: t('Could not open this item with the default application.') })
      }
    }).catch(() => {
      setSessionFeedback({ tone: 'error', message: t('Could not open this item with the default application.') })
    })
  }, [t])

  // Hot-exit restore is async and can resolve after the user has already picked
  // a session or switched views. Track any selection made since mount so the
  // restore only seeds the initial selection when there is still none.
  const hotExitNavigatedRef = useRef(false)
  useEffect(() => {
    if (selectedKey !== null) hotExitNavigatedRef.current = true
  }, [selectedKey])

  const handleHotExitRestore = useCallback((snapshot: RestorableFileTabs): void => {
    workspace.restoreFileTabs(snapshot)
    const activeWorktreeKey = snapshot.activeWorktreeKey
    if (activeWorktreeKey === null || hotExitNavigatedRef.current) return
    setSelectedKey((current) => current ?? activeWorktreeKey)
  }, [workspace.restoreFileTabs])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const command = event.metaKey || event.ctrlKey
      if (!command || event.altKey) return
      if (workspacePaneOpen) return
      const key = event.key.toLowerCase()
      if (!event.shiftKey) {
        if (key === 'k') {
          event.preventDefault()
          setCommandOpen(true)
          return
        }
        if (key !== 'p') return
        if (watchHostId === '' || watchWorktreeId === '') return
        event.preventDefault()
        setQuickOpen(true)
        return
      }
      if (key === 's') {
        event.preventDefault()
        void fileBuffers.saveAll().then((result) => {
          if (result.failedKey !== undefined) {
            setGlobalSaveNotice(result.message ?? t('Unable to save a file. Fix it and try again.'))
          }
        })
        return
      }
      if (key === 'f') {
        event.preventDefault()
        setInspectorClosing(false)
        setInspectorOpen(true)
        setInspectorMode('search')
        return
      }
      if (key === 'h') {
        event.preventDefault()
        const tab = activeTab(workspace.state)
        if (tab?.kind === 'file') {
          historyNonce.current += 1
          setHistoryFocus({ path: tab.path, nonce: historyNonce.current })
        } else {
          setHistoryFocus(null)
        }
        setInspectorClosing(false)
        setInspectorOpen(true)
        setInspectorMode('history')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [workspacePaneOpen, watchHostId, watchWorktreeId, workspace.state, t])

  useEffect(() => () => {
    if (inspectorCloseTimer.current !== null) {
      window.clearTimeout(inspectorCloseTimer.current)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers)
      })
      .catch(() => undefined)
    listHosts()
      .then((result) => {
        if (cancelled) return
        const online = result.hosts.find((entry) => entry.online) ?? result.hosts[0]
        setProviderHostId(online?.id ?? null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const activeWorkspaceTab = activeTab(workspace.state)
  const activeSessionId = activeWorkspaceTab?.kind === 'session'
    ? activeWorkspaceTab.sessionId
    : null
  const activeFilePath = activeWorkspaceTab?.kind === 'file'
    ? activeWorkspaceTab.path
    : null
  const activeFileIdentity: WorktreeTabIdentity | null = activeWorkspaceTab?.kind === 'file'
    ? {
        hostId: activeWorkspaceTab.hostId,
        repoId: activeWorkspaceTab.repoId,
        worktreeId: activeWorkspaceTab.worktreeId,
      }
    : null

  useEffect(() => {
    setHistoryFocus(null)
  }, [selectedKey])

  function showHistory(path: string): void {
    historyNonce.current += 1
    setHistoryFocus({ path, nonce: historyNonce.current })
    showInspector()
    setInspectorMode('history')
  }

  function openDiff(identity: WorktreeTabIdentity, input: OpenDiffInput): void {
    setSelectedKey(worktreeKey(identity.hostId, identity.repoId, identity.worktreeId))
    workspace.openDiff(identity, input)
    if (!isWideViewport()) closeInspector()
  }

  function openReviewAll(identity: WorktreeTabIdentity): void {
    setSelectedKey(worktreeKey(identity.hostId, identity.repoId, identity.worktreeId))
    workspace.openReview(identity)
    if (!isWideViewport()) closeInspector()
  }

  function closeTab(worktreeKey: string, tabKey: string): void {
    const tab = workspace.state.worktrees[worktreeKey]?.tabs.find((entry) => entry.key === tabKey)
    if (tab?.kind === 'file') {
      const key = bufferKey(tab.hostId, tab.repoId, tab.worktreeId, tab.path)
      if (isBufferDirty(fileBuffers.get(key))) {
        setCloseError(null)
        setPendingClose({ worktreeKey, tabKey, bufferKey: key, path: tab.path })
        return
      }
      fileBuffers.remove(key)
    }
    closeTabImmediately(worktreeKey, tabKey)
  }

  function closeTabImmediately(worktreeKey: string, tabKey: string): void {
    const result = workspace.closeTab(worktreeKey, tabKey)
    if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
  }

  function closeTabs(
    worktreeKey: string,
    tabKeys: string[],
    activeTabKey?: string | null,
  ): void {
    const result = workspace.closeTabs(worktreeKey, tabKeys, activeTabKey)
    if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
  }

  async function saveAndCloseTab(): Promise<void> {
    if (pendingClose === null) return
    setCloseSaving(true)
    setCloseError(null)
    const outcome = await fileBuffers.save(pendingClose.bufferKey)
    setCloseSaving(false)
    if (outcome.kind === 'saved' || outcome.kind === 'clean') {
      fileBuffers.remove(pendingClose.bufferKey)
      closeTabImmediately(pendingClose.worktreeKey, pendingClose.tabKey)
      setPendingClose(null)
      return
    }
    if (outcome.kind === 'conflict') {
      // Keep the tab open; its editor pane owns the conflict dialog.
      setPendingClose(null)
      return
    }
    setCloseError(outcome.message)
  }

  function discardAndCloseTab(): void {
    if (pendingClose === null) return
    fileBuffers.remove(pendingClose.bufferKey)
    closeTabImmediately(pendingClose.worktreeKey, pendingClose.tabKey)
    setPendingClose(null)
    setCloseError(null)
  }

  function cancelCloseTab(): void {
    setPendingClose(null)
    setCloseError(null)
  }

  function activateTab(worktreeKey: string, tabKey: string): void {
    const next = workspace.activateTab(worktreeKey, tabKey)
    if (next !== null) setSelectedKey(next)
  }

  function isWideViewport(): boolean {
    return typeof window === 'undefined'
      || typeof window.matchMedia !== 'function'
      || window.matchMedia('(min-width: 1280px)').matches
  }

  function showInspector(): void {
    if (inspectorCloseTimer.current !== null) {
      window.clearTimeout(inspectorCloseTimer.current)
      inspectorCloseTimer.current = null
    }
    setInspectorClosing(false)
    setInspectorOpen(true)
  }

  function closeInspector(): void {
    if (isWideViewport()) {
      setInspectorOpen(false)
      return
    }
    setInspectorClosing(true)
    if (inspectorCloseTimer.current !== null) window.clearTimeout(inspectorCloseTimer.current)
    inspectorCloseTimer.current = window.setTimeout(() => {
      inspectorCloseTimer.current = null
      setInspectorClosing(false)
      setInspectorOpen(false)
    }, 200)
  }

  function openFilesBrowser(hostId: string, repoId: string, worktreeId: string): void {
    setSelectedKey(worktreeKey(hostId, repoId, worktreeId))
    showInspector()
    setInspectorMode('files')
    workspace.activateWorktree({ hostId, repoId, worktreeId })
  }

  function openFile(
    identity: WorktreeTabIdentity,
    path: string,
    options?: { preview?: boolean; line?: number | null },
  ): void {
    setSelectedKey(worktreeKey(identity.hostId, identity.repoId, identity.worktreeId))
    workspace.openFile(identity, path, options)
    if (!isWideViewport()) closeInspector()
  }

  function handleFilePathRenamed(
    identity: WorktreeTabIdentity,
    from: string,
    to: string,
  ): void {
    workspace.renameFile(identity, from, to)
    fileBuffers.rename(identity.hostId, identity.repoId, identity.worktreeId, from, to)
  }

  function handleFilesRemoved(identity: WorktreeTabIdentity, paths: string[]): void {
    const result = workspace.closeFilesUnder(identity, paths)
    fileBuffers.removeUnder(identity.hostId, identity.repoId, identity.worktreeId, paths)
    if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
  }

  function handleSessionAction(
    action: SessionActionKind | 'rename',
    selection: SessionSelection,
  ): void {
    if (action === 'rename') {
      workspace.syncSession(selection)
      return
    }
    if (action === 'remove') {
      const result = workspace.removeSession(selection)
      const removedKey = sessionKey(
        selection.host.id,
        selection.repo.id,
        selection.worktree.id,
        selection.session.id,
      )
      if (selectedKey === removedKey) {
        setSelectedKey(
          result.nextSelectionKey
            ?? worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id),
        )
      } else if (result.activeClosed && result.nextSelectionKey !== null) {
        setSelectedKey(result.nextSelectionKey)
      }
      return
    }
    if (action === 'resume' || action === 'restart') {
      const nextKey = workspace.relaunchSession(selection)
      setSelectedKey(nextKey)
      return
    }
    workspace.syncSession(selection)
  }

  function closeSessionByIdentity(identity: SessionTabIdentity): void {
    const result = workspace.closeSessionByIdentity(identity)
    if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
  }

  async function handleSessionTabAction(
    action: SessionStatusAction,
    identity: SessionTabIdentity,
    title: string,
  ): Promise<void> {
    if (action === 'close') {
      closeSessionByIdentity(identity)
      return
    }
    if (action === 'remove') {
      setSessionRemovalError(null)
      setSessionRemoval({ identity, title })
      return
    }
    if (action === 'retry') return

    setSessionActionPending({ sessionId: identity.sessionId, action })
    setSessionFeedback(null)
    try {
      const result = await runSessionLifecycle(action, identity.hostId, identity.sessionId)
      workspace.applySessionSnapshot(identity, result.session, {
        bumpAttach: result.session.state === 'live' || result.session.state === 'starting',
        ensureOpen: true,
      })
      setSelectedKey(sessionKey(
        identity.hostId,
        identity.repoId,
        identity.worktreeId,
        identity.sessionId,
      ))
      if (result.warnings !== null && result.warnings.length > 0) {
        setSessionFeedback({ tone: 'info', message: result.warnings.join(' · ') })
      }
    } catch (cause) {
      setSessionFeedback({
        tone: 'error',
        message: describeSessionActionError(action, title, cause, t),
      })
    } finally {
      setSessionActionPending(null)
    }
  }

  async function confirmSessionRemoval(): Promise<void> {
    if (sessionRemoval === null || sessionRemoving) return
    const target = sessionRemoval
    setSessionRemoving(true)
    setSessionRemovalError(null)
    try {
      await removeSession(target.identity.hostId, target.identity.sessionId)
    } catch (cause) {
      if (!(cause instanceof ApiError && cause.code === 'session_not_found')) {
        setSessionRemovalError(describeSessionActionError('remove', target.title, cause, t))
        setSessionRemoving(false)
        return
      }
    }
    const removedKey = sessionKey(
      target.identity.hostId,
      target.identity.repoId,
      target.identity.worktreeId,
      target.identity.sessionId,
    )
    const result = workspace.closeSessionByIdentity(target.identity)
    if (selectedKey === removedKey) {
      setSelectedKey(result.nextSelectionKey ?? worktreeKey(
        target.identity.hostId,
        target.identity.repoId,
        target.identity.worktreeId,
      ))
    } else if (result.activeClosed && result.nextSelectionKey !== null) {
      setSelectedKey(result.nextSelectionKey)
    }
    setSessionRemoving(false)
    setSessionRemoval(null)
  }

  function handleRepositoryRemoved(host: Host, repo: Repo): void {
    const result = workspace.removeRepo(host.id, repo.id)
    const repoPrefix = `repo:${host.id}:${repo.id}`
    const worktreePrefix = `worktree:${host.id}:${repo.id}:`
    const sessionPrefix = `session:${host.id}:${repo.id}:`
    const selectedInRepo = selectedKey === repoPrefix
      || (selectedKey?.startsWith(worktreePrefix) ?? false)
      || (selectedKey?.startsWith(sessionPrefix) ?? false)
    if (result.activeClosed || selectedInRepo) {
      setSelectedKey(result.nextSelectionKey ?? hostKey(host.id))
    }
  }

  function handleWorktreeRemoved(host: Host, repo: Repo, worktree: Worktree): void {
    const result = workspace.removeWorktree(host.id, repo.id, worktree.id)
    const worktreeKeyValue = worktreeKey(host.id, repo.id, worktree.id)
    const selectedInWorktree = selectedKey === worktreeKeyValue
      || (selectedKey?.startsWith(`session:${host.id}:${repo.id}:${worktree.id}:`) ?? false)
    if (result.activeClosed || selectedInWorktree) {
      setSelectedKey(result.nextSelectionKey ?? repoKey(host.id, repo.id))
    }
  }

  function handleHostRevokedId(hostId: string): void {
    const result = workspace.removeHost(hostId)
    const selectedInHost = selectedKey === `host:${hostId}`
      || (selectedKey?.startsWith(`repo:${hostId}:`) ?? false)
      || (selectedKey?.startsWith(`worktree:${hostId}:`) ?? false)
      || (selectedKey?.startsWith(`session:${hostId}:`) ?? false)
    if (result.activeClosed || selectedInHost) setSelectedKey(null)
  }

  function handleHostRevoked(host: Host): void {
    handleHostRevokedId(host.id)
  }

  function openBot(entry: BotEntry): void {
    setSettingsOpen(false)
    setGroupView(null)
    setBotView({
      hostId: entry.host.id,
      botId: entry.bot.id,
      settings: false,
    })
  }

  function openBotSettings(entry: BotEntry): void {
    setSettingsOpen(false)
    setGroupView(null)
    setBotView({
      hostId: entry.host.id,
      botId: entry.bot.id,
      settings: true,
    })
  }

  function handleBotCreated(hostId: string, bot: BotEntry['bot']): void {
    bots.addBot(hostId, bot)
    setNewBotOpen(false)
    setSettingsOpen(false)
    setGroupView(null)
    setBotView({ hostId, botId: bot.id, settings: false })
  }

  function openGroup(groupId: string): void {
    setSettingsOpen(false)
    setBotView(null)
    setGroupMembersSignal(0)
    setGroupView({ groupId })
  }

  function handleGroupCreated(group: BotGroup): void {
    bots.replaceGroup(groupSummaryFromSnapshot(group))
    setNewGroupOpen(false)
    setSettingsOpen(false)
    setBotView(null)
    setGroupMembersSignal(0)
    setGroupView({ groupId: group.id })
  }

  function handleGroupUpdated(group: BotGroup): void {
    const previous = bots.groups.find((entry) => entry.id === group.id)
    bots.replaceGroup(groupSummaryFromSnapshot(group, previous))
  }

  function handleOpenGroupMembers(group: BotGroupSummary): void {
    setSettingsOpen(false)
    setBotView(null)
    setGroupView((current) => current?.groupId === group.id ? current : { groupId: group.id })
    setGroupMembersSignal((value) => value + 1)
  }

  async function handleStopGroup(group: BotGroupSummary): Promise<void> {
    const result = await stopBotGroup(group.id)
    const previous = bots.groups.find((entry) => entry.id === group.id) ?? group
    bots.replaceGroup(groupSummaryFromSnapshot(result.group, previous))
  }

  function handleOpenBotChatFromGroup(member: BotGroupMember): boolean {
    const entry = bots.entries.find((candidate) => (
      candidate.host.id === member.botHostId && candidate.bot.id === member.botId
    ))
    if (entry === undefined) return false
    openBot(entry)
    return true
  }

  function requestGroupRename(target: GroupNameTarget): void {
    setGroupRenameError(null)
    setGroupRename(target)
  }

  async function confirmGroupRename(name: string): Promise<void> {
    if (groupRename === null || groupRenameBusy) return
    const target = groupRename
    setGroupRenameBusy(true)
    setGroupRenameError(null)
    try {
      const result = await renameBotGroup(target.id, name)
      const previous = bots.groups.find((entry) => entry.id === result.group.id)
      bots.replaceGroup(groupSummaryFromSnapshot(result.group, previous))
      setGroupRename(null)
    } catch (cause) {
      setGroupRenameError(describeGroupError(cause, t('The room could not be renamed.'), t))
    } finally {
      setGroupRenameBusy(false)
    }
  }

  function requestGroupDelete(target: GroupNameTarget): void {
    setGroupRemovalError(null)
    setGroupRemoval(target)
  }

  async function confirmGroupDelete(): Promise<void> {
    if (groupRemoval === null || groupRemoving) return
    const target = groupRemoval
    setGroupRemoving(true)
    try {
      await deleteBotGroup(target.id)
    } catch (cause) {
      if (!(cause instanceof ApiError && (cause.code === 'group_not_found' || cause.code === 'not_found'))) {
        setGroupRemovalError(describeGroupError(cause, t('The group could not be deleted.'), t))
        setGroupRemoving(false)
        return
      }
    }
    bots.removeGroup(target.id)
    removeGroupWorkspaceState(target.id)
    if (groupView !== null && groupView.groupId === target.id) setGroupView(null)
    if (groupRename !== null && groupRename.id === target.id) setGroupRename(null)
    setGroupRemovalError(null)
    setGroupRemoving(false)
    setGroupRemoval(null)
  }

  async function openGroupWorker(worker: BotGroupWorker): Promise<void> {
    if (
      worker.hostId === undefined || worker.hostId === ''
      || worker.repoId === undefined || worker.repoId === ''
      || worker.worktreeId === undefined || worker.worktreeId === ''
      || worker.sessionId === undefined || worker.sessionId === ''
    ) {
      throw new Error(t('Could not open the worker session.'))
    }
    const api = hostTreeApiRef.current
    if (api === null) throw new Error(t('Could not open the worker session.'))
    setSettingsOpen(false)
    await api.openSession({
      hostId: worker.hostId,
      repoId: worker.repoId,
      worktreeId: worker.worktreeId,
      sessionId: worker.sessionId,
    })
    setBotView(null)
    setGroupView(null)
  }

  async function openBotWorker(worker: BotWorker, view: 'session' | 'review' = 'session'): Promise<void> {
    if (!workerHasSession(worker) || worker.worktreeId === undefined || worker.sessionId === undefined) return
    const api = hostTreeApiRef.current
    if (api === null) throw new Error(t('Could not open the worker session.'))
    setSettingsOpen(false)
    await api.openSession({
      hostId: worker.hostId,
      repoId: worker.repoId,
      worktreeId: worker.worktreeId,
      sessionId: worker.sessionId,
    })
    setBotView(null)
    setGroupView(null)
    if (view === 'review') {
      openReviewAll({ hostId: worker.hostId, repoId: worker.repoId, worktreeId: worker.worktreeId })
    }
  }

  function requestBotDelete(entry: BotEntry): void {
    setBotRemovalError(null)
    setBotRemoval(entry)
  }

  async function confirmBotDelete(): Promise<void> {
    if (botRemoval === null || botRemoving) return
    const target = botRemoval
    setBotRemoving(true)
    setBotRemovalError(null)
    try {
      await deleteBot(target.host.id, target.bot.id)
    } catch (cause) {
      if (!(cause instanceof ApiError && cause.code === 'bot_not_found')) {
        setBotRemovalError(describeBotError(cause, t('The bot could not be deleted.'), t))
        setBotRemoving(false)
        return
      }
    }
    bots.removeBot(target.host.id, target.bot.id)
    removeBotWorkspaceState(target.host.id, target.bot.id)
    if (botView !== null && botView.hostId === target.host.id && botView.botId === target.bot.id) {
      setBotView(null)
    }
    setBotRemoving(false)
    setBotRemoval(null)
  }

  async function revokeHostAction(host: Host): Promise<void> {
    const shellWsl = typeof window === 'undefined' ? undefined : window.icodeShell?.wsl
    if (shellWsl !== undefined) {
      const handled = await shellWsl.removeByHostId(host.id)
      if (handled) return
    }
    await revokeHost(host.id)
  }

  function clampBotsHeight(next: number): number {
    const parent = botsSectionRef.current?.parentElement
    const parentHeight = parent?.clientHeight ?? 0
    const max = parentHeight > 0 ? Math.max(BOTS_MIN_HEIGHT, parentHeight - 72) : BOTS_MIN_HEIGHT + 400
    return Math.min(max, Math.max(BOTS_MIN_HEIGHT, Math.round(next)))
  }

  function applyBotsHeight(next: number): void {
    const clamped = clampBotsHeight(next)
    botsHeightRef.current = clamped
    setBotsHeight(clamped)
  }

  function persistBotsHeight(next: number | null): void {
    try {
      if (next === null) window.localStorage.removeItem(BOTS_HEIGHT_KEY)
      else window.localStorage.setItem(BOTS_HEIGHT_KEY, String(next))
    } catch {
      // Per-browser layout preference only.
    }
  }

  const railHostLabel = selectedBotEntry !== null
    ? `Local · ${selectedBotEntry.host.name}`
    : activeSelection === null
      ? 'Local'
      : `Local · ${activeSelection.host.name}`

  const commands: CommandAction[] = [
    {
      id: 'add-project',
      label: t('Add project'),
      run: () => {
        setCommandOpen(false)
        setSettingsOpen(false)
        setRailOpen(true)
        window.setTimeout(() => hostTreeApiRef.current?.openAddProject(), 0)
      },
    },
    {
      id: 'refresh-projects',
      label: t('Refresh projects'),
      run: () => {
        setCommandOpen(false)
        hostTreeApiRef.current?.refresh()
      },
    },
    {
      id: 'quick-open',
      label: t('Quick open file'),
      hint: 'Ctrl+P',
      run: () => {
        setCommandOpen(false)
        if (watchHostId !== '' && watchWorktreeId !== '') setQuickOpen(true)
      },
    },
    {
      id: 'search',
      label: t('Search in files'),
      hint: 'Ctrl+Shift+F',
      run: () => {
        setCommandOpen(false)
        showInspector()
        setInspectorMode('search')
      },
    },
    {
      id: 'history',
      label: t('Open history'),
      hint: 'Ctrl+Shift+H',
      run: () => {
        setCommandOpen(false)
        if (activeFilePath !== null) showHistory(activeFilePath)
        else {
          setHistoryFocus(null)
          showInspector()
          setInspectorMode('history')
        }
      },
    },
    {
      id: 'save-all',
      label: t('Save all files'),
      hint: 'Ctrl+Shift+S',
      run: () => {
        setCommandOpen(false)
        void fileBuffers.saveAll().then((result) => {
          if (result.failedKey !== undefined) {
            setGlobalSaveNotice(result.message ?? t('Unable to save a file. Fix it and try again.'))
          }
        })
      },
    },
    {
      id: 'rail',
      label: railOpen ? t('Collapse projects') : t('Expand projects'),
      run: () => {
        setCommandOpen(false)
        setRailOpen((open) => !open)
      },
    },
    {
      id: 'inspector',
      label: inspectorOpen ? t('Collapse inspector') : t('Expand inspector'),
      run: () => {
        setCommandOpen(false)
        if (inspectorOpen) closeInspector()
        else showInspector()
      },
    },
    ...(typeof window !== 'undefined' && window.icodeShell?.platform === 'win32'
      ? [{
          id: 'add-wsl-host',
          label: t('Add WSL host'),
          run: () => {
            setCommandOpen(false)
            setSettingsOpen(true)
            setWslAddNonce((value) => value + 1)
          },
        }]
      : []),
    {
      id: 'settings',
      label: t('Settings'),
      run: () => {
        setCommandOpen(false)
        setSettingsOpen(true)
      },
    },
  ]

  return (
    <div className="desktop-workbench flex h-full flex-col overflow-hidden bg-canvas text-ink">
      <TitleBar
        brandAction={(
          <button
            type="button"
            aria-label={railOpen ? t('Collapse projects') : t('Expand projects')}
            aria-pressed={railOpen}
            title={railOpen ? t('Collapse projects') : t('Expand projects')}
            onClick={() => setRailOpen((open) => !open)}
            className="grid h-7 w-7 place-items-center rounded-[6px] text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <PanelLeftIcon className="h-4 w-4" collapsed={!railOpen} />
          </button>
        )}
        panelActions={(
          <>
            <button
              type="button"
              aria-label={t('Attention')}
              aria-expanded={attentionOpen}
              title={t('Attention')}
              onClick={() => setAttentionOpen(true)}
              className={`relative grid h-7 w-7 place-items-center rounded-[6px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                attentionOpen ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <BellIcon className="h-4 w-4" />
              {needsYou.length > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 grid h-3 min-w-3 place-items-center rounded-full bg-ink px-[2px] font-mono text-[8px] leading-none tabular-nums text-canvas ring-[1.5px] ring-canvas">
                  {needsYou.length > 99 ? '99+' : needsYou.length}
                </span>
              ) : null}
            </button>
            {!workspacePaneOpen ? (
              <button
                type="button"
                aria-label={inspectorOpen ? t('Collapse inspector') : t('Expand inspector')}
                aria-pressed={inspectorOpen}
                title={inspectorOpen ? t('Collapse inspector') : t('Expand inspector')}
                onClick={() => {
                  if (inspectorOpen) closeInspector()
                  else showInspector()
                }}
                className="grid h-7 w-7 place-items-center rounded-[6px] text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <PanelRightIcon className="h-4 w-4" collapsed={!inspectorOpen} />
              </button>
            ) : null}
          </>
        )}
      />
      {/* Mounted outside the workbench/Bot/Settings branches so hot-exit
          restore runs once per app load and pending saves survive view switches. */}
      <HotExitKeeper state={workspace.state} onRestore={handleHotExitRestore} />
      <div className="flex min-h-0 flex-1 gap-2 overflow-hidden px-2 pb-2 pt-2">
        <div
          className={`relative min-h-0 shrink-0 ${railOpen ? 'flex' : 'hidden'}`}
          style={{ width: `${String(railWidth)}px` }}
        >
          <aside className="ic-sidebar flex min-h-0 w-full flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col">
            <div
              ref={botsSectionRef}
              data-sidebar-bots-section=""
              className={`relative flex shrink-0 flex-col overflow-hidden px-1 ${
                botsHeight === null ? 'max-h-[40%]' : ''
              }`}
              style={botsHeight === null
                ? { minHeight: BOTS_MIN_HEIGHT }
                : { height: botsHeight, minHeight: BOTS_MIN_HEIGHT, maxHeight: 'calc(100% - 72px)' }}
            >
              <div data-sidebar-bots-scroll="" className="min-h-0 overflow-y-auto pb-1">
                <BotSidebar
                  entries={bots.entries}
                  loading={bots.loading}
                  error={bots.error}
                  selectedKey={selectedBotEntry?.key ?? null}
                  onRetry={() => { void bots.refresh() }}
                  onSelectBot={openBot}
                  onOpenSettings={openBotSettings}
                  onNewBot={() => setNewBotOpen(true)}
                  onRequestDelete={requestBotDelete}
                  onSessionUpdated={bots.updateSession}
                  groups={bots.groups}
                  selectedGroupId={groupView?.groupId ?? null}
                  onSelectGroup={(group) => openGroup(group.id)}
                  onRenameGroup={(group) => requestGroupRename({
                    id: group.id, name: group.name, hostName: group.hostName, folder: group.folder,
                  })}
                  onManageGroupMembers={handleOpenGroupMembers}
                  onStopGroup={handleStopGroup}
                  onRequestDeleteGroup={(group) => requestGroupDelete({
                    id: group.id, name: group.name, hostName: group.hostName, folder: group.folder,
                  })}
                  onNewGroup={() => setNewGroupOpen(true)}
                />
              </div>
            </div>
            <div
              role="separator"
              data-sidebar-bots-resize-handle=""
              aria-label={t('Resize bots and projects')}
              aria-orientation="horizontal"
              aria-valuemin={BOTS_MIN_HEIGHT}
              aria-valuenow={botsHeight ?? undefined}
              tabIndex={0}
              title={t('Drag to resize; double-click to reset')}
              className="group relative z-10 flex h-2 shrink-0 cursor-row-resize items-center px-2 outline-none"
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                const section = botsSectionRef.current
                if (section === null) return
                event.currentTarget.setPointerCapture(event.pointerId)
                botsSplitDrag.current = { startY: event.clientY, startHeight: section.offsetHeight }
              }}
              onPointerMove={(event) => {
                const current = botsSplitDrag.current
                if (current === null) return
                applyBotsHeight(current.startHeight + (event.clientY - current.startY))
              }}
              onPointerUp={(event) => {
                if (botsSplitDrag.current === null) return
                botsSplitDrag.current = null
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId)
                }
                const next = botsHeightRef.current
                if (next !== null) persistBotsHeight(next)
              }}
              onPointerCancel={() => {
                botsSplitDrag.current = null
              }}
              onDoubleClick={() => {
                persistBotsHeight(null)
                botsHeightRef.current = null
                setBotsHeight(null)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                event.preventDefault()
                const current = botsHeightRef.current ?? botsSectionRef.current?.offsetHeight ?? BOTS_MIN_HEIGHT
                const next = clampBotsHeight(current + (event.key === 'ArrowDown' ? 16 : -16))
                persistBotsHeight(next)
                applyBotsHeight(next)
              }}
            >
              <span
                aria-hidden="true"
                className="h-px w-full bg-line transition-colors group-hover:bg-line-strong group-focus-visible:bg-accent"
              />
            </div>
            <div data-sidebar-projects-scroll="" className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
            <HostTree
              selectedKey={workspacePaneOpen ? null : selectedKey}
              activeSessionId={workspacePaneOpen ? null : activeSessionId}
              isAdmin={false}
              onSessionAction={handleSessionAction}
              onWorktreeRemoved={handleWorktreeRemoved}
              onRepositoryRemoved={handleRepositoryRemoved}
              onHostRevoked={handleHostRevoked}
              revokeHost={revokeHostAction}
              onOpenFiles={(selection) => openFilesBrowser(
                selection.host.id,
                selection.repo.id,
                selection.worktree.id,
              )}
              onSelectionChange={setActiveSelection}
              apiRef={hostTreeApiRef}
              onAttentionChange={setAttentionItems}
              attentionActionsRef={attentionActionsRef}
              onSelect={(next) => {
                hotExitNavigatedRef.current = true
                setSettingsOpen(false)
                setBotView(null)
                setGroupView(null)
                if (next === null) {
                  setSelectedKey(null)
                  return
                }
                setSelectedKey(selectionKey(next))
                workspace.handleTreeSelection(next)
              }}
            />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 border-t border-line/60 px-3 py-2 text-[11.5px] text-muted">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
            <span className="min-w-0 truncate" title={railHostLabel}>{railHostLabel}</span>
            <button
              type="button"
              onClick={() => setSettingsOpen((open) => !open)}
              aria-label={t('Settings')}
              aria-pressed={settingsOpen}
              title={t('Settings')}
              className={`ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-md transition-colors ${
                settingsOpen
                  ? 'bg-panel-raised text-ink'
                  : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <GearIcon className="h-4 w-4" />
            </button>
          </div>
          </aside>

          <div
            role="separator"
            aria-label={t('Resize projects')}
            aria-orientation="vertical"
            aria-valuemin={RAIL_MIN_WIDTH}
            aria-valuemax={RAIL_MAX_WIDTH}
            aria-valuenow={railWidth}
            tabIndex={0}
            title={t('Drag to resize; double-click to reset')}
            className="group absolute inset-y-0 -right-1 z-10 hidden w-2 cursor-col-resize items-center justify-center focus-visible:outline-none xl:flex"
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              railDrag.current = { startX: event.clientX, startWidth: railWidth }
            }}
            onPointerMove={(event) => {
              const current = railDrag.current
              if (current === null) return
              setRailWidth(clampRailWidth(current.startWidth + (event.clientX - current.startX)))
            }}
            onPointerUp={(event) => {
              const current = railDrag.current
              if (current === null) return
              railDrag.current = null
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId)
              }
              const next = clampRailWidth(current.startWidth + (event.clientX - current.startX))
              setRailWidth(next)
              try {
                window.localStorage.setItem(RAIL_WIDTH_KEY, String(next))
              } catch {
                // Per-browser layout preference only.
              }
            }}
            onPointerCancel={() => {
              if (railDrag.current === null) return
              railDrag.current = null
              try {
                window.localStorage.setItem(RAIL_WIDTH_KEY, String(railWidth))
              } catch {
                // Per-browser layout preference only.
              }
            }}
            onDoubleClick={() => {
              const reset = defaultRailWidth()
              setRailWidth(reset)
              try {
                window.localStorage.setItem(RAIL_WIDTH_KEY, String(reset))
              } catch {
                // Per-browser layout preference only.
              }
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              const next = clampRailWidth(railWidth + (event.key === 'ArrowRight' ? 16 : -16))
              setRailWidth(next)
              try {
                window.localStorage.setItem(RAIL_WIDTH_KEY, String(next))
              } catch {
                // Per-browser layout preference only.
              }
            }}
          >
            <span
              aria-hidden="true"
              className="h-8 w-0.5 rounded-full bg-line transition-colors group-hover:bg-accent/70 group-focus-visible:bg-accent"
            />
          </div>
        </div>

        {railOpen ? null : (
          <div className="flex w-11 shrink-0 flex-col items-center rounded-md border border-line bg-panel text-muted">
            <button
              type="button"
              onClick={() => setRailOpen(true)}
              aria-label={t('Expand projects')}
              title={t('Expand projects')}
              className="flex min-h-0 flex-1 flex-col items-center gap-2.5 rounded-md pt-2 transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] border border-line bg-panel-raised text-ink">
                <PanelLeftIcon className="h-5 w-5" collapsed />
              </span>
              <span
                className="text-[10px] font-semibold uppercase tracking-[0.16em]"
                style={{ writingMode: 'vertical-rl' }}
              >
                {t('Projects')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen((open) => !open)}
              aria-label={t('Settings')}
              aria-pressed={settingsOpen}
              title={t('Settings')}
              className={`mb-2 grid h-7 w-7 shrink-0 place-items-center rounded-[7px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                settingsOpen
                  ? 'bg-panel-raised text-ink'
                  : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <GearIcon className="h-4 w-4" />
            </button>
          </div>
        )}

        <main className="flex min-h-0 min-w-0 flex-1 gap-2 overflow-hidden">
          {settingsOpen ? (
            <SettingsPage
              hostId={providerHostId ?? activeSelection?.host.id ?? null}
              onOpenProviders={(options) => {
                setProviderOptions(options ?? {})
                setProvidersOpen(true)
              }}
              providersRefreshKey={settingsRefresh}
              wslAddSignal={wslAddNonce}
              onHostsChanged={() => hostTreeApiRef.current?.refresh()}
              onHostRemoved={handleHostRevokedId}
            />
          ) : groupView !== null ? (
            <BotGroupWorkspace
              key={groupView.groupId}
              groupId={groupView.groupId}
              localHostId={runtimeInfo?.localHostId ?? null}
              entries={bots.entries}
              hosts={bots.hosts}
              onOpenBotChat={handleOpenBotChatFromGroup}
              onOpenWorker={openGroupWorker}
              onGroupUpdated={handleGroupUpdated}
              onGroupsChanged={() => { void bots.refreshSilent() }}
              onRequestRename={(group) => requestGroupRename({
                id: group.id, name: group.name, hostName: group.hostName, folder: group.folder,
              })}
              onRequestDelete={(group) => requestGroupDelete({
                id: group.id, name: group.name, hostName: group.hostName, folder: group.folder,
              })}
              onBackToWorkbench={() => setGroupView(null)}
              onRevealPath={handleRevealInOs}
              openMembersSignal={groupMembersSignal}
            />
          ) : botView !== null ? (
            selectedBotEntry === null ? (
              <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 rounded-md border border-line bg-panel p-6 text-center">
                <strong className="text-[13px] font-semibold text-ink">{t('This bot is no longer available.')}</strong>
                <Button size="sm" onClick={() => setBotView(null)}>{t('Back to workbench')}</Button>
              </section>
            ) : botView.settings ? (
              <BotSettingsPage
                key={selectedBotEntry.key}
                host={selectedBotEntry.host}
                bot={selectedBotEntry.bot}
                chats={selectedBotEntry.chats}
                workspaceRoot={bots.workspaceRootByHost[selectedBotEntry.host.id]}
                localHostId={runtimeInfo?.localHostId ?? null}
                onOpenChat={() => setBotView({ ...botView, settings: false })}
                onUpdated={(bot, session) => {
                  bots.updateBot(selectedBotEntry.host.id, bot)
                  if (session !== undefined) {
                    bots.setBotChats(selectedBotEntry.host.id, bot.id, [session])
                  }
                  // Refresh sidebar rows and group member faces after an
                  // identity or harness-switch save.
                  void bots.refreshSilent()
                }}
                onChatsChanged={bots.setBotChats}
                onRequestDelete={() => requestBotDelete(selectedBotEntry)}
              />
            ) : (
              <BotWorkspace
                key={selectedBotEntry.key}
                host={selectedBotEntry.host}
                bot={selectedBotEntry.bot}
                chats={selectedBotEntry.chats}
                workers={selectedBotEntry.workers}
                onChatsChanged={bots.setBotChats}
                onSessionUpdated={bots.updateSession}
                onWorkersChanged={bots.setBotWorkers}
                onOpenWorker={openBotWorker}
                localHostId={runtimeInfo?.localHostId ?? null}
                onRevealPath={handleRevealInOs}
                onOpenSettings={() => setBotView({ ...botView, settings: true })}
              />
            )
          ) : (
            <>
              <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel">
                {requiredUpdate !== null ? (
                  <div className="flex shrink-0 items-center gap-2 border-b border-warning/40 bg-warning/5 px-3 py-1.5 text-[11px] text-warning">
                    <span className="min-w-0 flex-1 truncate">
                      {t('This update is required. New sessions and turns are paused until it is installed; running sessions keep running.')}
                      {requiredUpdate.targetVersion ? ` (${requiredUpdate.targetVersion})` : ''}
                    </span>
                    {updates.state?.status === 'downloaded' ? (
                      <Button size="sm" variant="primary" onClick={updates.install}>
                        {t('Restart & install')}
                      </Button>
                    ) : updates.state?.status === 'available' ? (
                      <Button size="sm" variant="primary" onClick={updates.download}>
                        {t('Download')}
                      </Button>
                    ) : updates.state?.supported === true ? (
                      <Button size="sm" variant="ghost" onClick={updates.check}>
                        {t('Check for updates')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {updates.state !== null && (
                  updates.state.status === 'available'
                  || updates.state.status === 'downloading'
                  || updates.state.status === 'downloaded'
                ) ? (
                  <div className="flex shrink-0 items-center gap-2 border-b border-line/60 px-3 py-1.5 text-[11px]">
                    <span className="min-w-0 flex-1 truncate text-muted">
                      {updates.state.status === 'available'
                        ? t('iCode {version} is available', { version: updates.state.version ?? '' })
                        : updates.state.status === 'downloaded'
                          ? t('Update {version} is ready to install', { version: updates.state.version ?? '' })
                          : t('Downloading update…')}
                    </span>
                    {updates.state.status === 'downloading' ? (
                      <span className="shrink-0 text-[10.5px] tabular-nums text-muted">
                        {updates.state.percent ?? 0}%
                      </span>
                    ) : null}
                    {updates.state.status === 'available' ? (
                      <Button size="sm" variant="primary" onClick={updates.download}>
                        {t('Download')}
                      </Button>
                    ) : null}
                    {updates.state.status === 'downloaded' ? (
                      <Button size="sm" variant="primary" onClick={updates.install}>
                        {t('Restart & install')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {globalSaveNotice !== null ? (
                  <div className="shrink-0 px-3 py-1.5">
                    <Alert
                      type="error"
                      showIcon
                      message={globalSaveNotice}
                      closable
                      onClose={() => setGlobalSaveNotice(null)}
                    />
                  </div>
                ) : null}
                {sessionFeedback !== null ? (
                  <div className="shrink-0 px-3 py-1.5">
                    <Alert
                      type={sessionFeedback.tone === 'error' ? 'error' : 'info'}
                      showIcon
                      message={sessionFeedback.message}
                      closable
                      onClose={() => setSessionFeedback(null)}
                    />
                  </div>
                ) : null}
                <WorkspaceSurface
                  state={workspace.state}
                  visible
                  onActivateTab={activateTab}
                  onReorderTab={workspace.reorderTab}
                  onCloseTab={closeTab}
                  onCloseTabs={closeTabs}
                  onTabState={workspace.setTabState}
                  onPinTab={workspace.pinTab}
                  onFilesChanged={syncFiles}
                  scmRefreshKey={diffRevision}
                  isAdmin={false}
                  onSessionAction={(action, identity, title) => {
                    void handleSessionTabAction(action, identity, title)
                  }}
                  onSessionSnapshot={(identity, session) => {
                    workspace.applySessionSnapshot(identity, session)
                  }}
                  pendingSessionId={sessionActionPending?.sessionId ?? null}
                  pendingAction={sessionActionPending?.action ?? null}
                  statusIllustration={<SessionIcon className="h-5 w-5" />}
                  onShowHistory={showHistory}
                  onOpenFile={(identity, path, options) => openFile(identity, path, { preview: true, ...options })}
                  onOpenDiff={openDiff}
                  activeSessionId={activeSelection?.kind === 'session' ? activeSelection.session.id : null}
                  onOpenPath={handleOpenPath}
                  onRevealPath={handleRevealInOs}
                  localHostId={runtimeInfo?.localHostId ?? null}
                  onBrowseFiles={(identity) => openFilesBrowser(
                    identity.hostId,
                    identity.repoId,
                    identity.worktreeId,
                  )}
                />
              </section>
              {inspectorOpen || inspectorClosing ? (
                <>
                  <div
                    aria-hidden="true"
                    data-state={inspectorClosing ? 'closing' : 'open'}
                    className="inspector-backdrop fixed inset-0 z-30 xl:hidden"
                    onClick={closeInspector}
                  />
                  <div className="contents min-h-0 xl:block xl:shrink-0 xl:overflow-hidden xl:rounded-md xl:border xl:border-line xl:bg-panel">
                    <InspectorPane
                      selection={activeSelection}
                      providers={providers}
                      mode={inspectorMode}
                      onModeChange={(mode) => {
                        setHistoryFocus(null)
                        setInspectorMode(mode)
                      }}
                      onOpenFile={openFile}
                      onOpenDiff={openDiff}
                      onReviewAll={openReviewAll}
                      onShowHistory={showHistory}
                      historyFocus={historyFocus}
                      onPathRenamed={handleFilePathRenamed}
                      onPathsRemoved={handleFilesRemoved}
                      onRootsChange={setTreeRoots}
                      onSyncReady={handleTreeSyncReady}
                      importController={importController}
                      onOpenTerminal={handleOpenTerminal}
                      localHostId={runtimeInfo?.localHostId ?? null}
                      onRevealInOs={handleRevealInOs}
                      onFilesChanged={syncFiles}
                      activeFilePath={activeFilePath}
                      activeFileIdentity={activeFileIdentity}
                      drawerState={inspectorClosing ? 'closing' : 'open'}
                      onClose={closeInspector}
                    />
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={showInspector}
                  aria-label={t('Expand inspector')}
                  title={t('Expand inspector')}
                  className="flex w-11 shrink-0 flex-col items-center rounded-md border border-line bg-panel pt-2 text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] border border-line bg-panel-raised text-ink">
                    <PanelRightIcon className="h-5 w-5" collapsed />
                  </span>
                </button>
              )}
            </>
          )}
        </main>
      </div>
      <ProvidersDialog
        open={providersOpen}
        hostId={providerHostId ?? activeSelection?.host.id ?? null}
        initialHarness={providerOptions.harness}
        startAdding={providerOptions.startAdding}
        onClose={() => {
          setProvidersOpen(false)
          setProviderOptions({})
          setSettingsRefresh((value) => value + 1)
        }}
      />
      <NewBotDialog
        open={newBotOpen}
        hosts={bots.hosts}
        entries={bots.entries}
        workspaceRootByHost={bots.workspaceRootByHost}
        localHostId={runtimeInfo?.localHostId ?? null}
        onClose={() => setNewBotOpen(false)}
        onCreated={handleBotCreated}
      />
      <NewGroupDialog
        open={newGroupOpen}
        hosts={bots.hosts}
        entries={bots.entries}
        localHostId={runtimeInfo?.localHostId ?? null}
        onClose={() => setNewGroupOpen(false)}
        onCreated={handleGroupCreated}
      />
      <RenameGroupDialog
        target={groupRename}
        busy={groupRenameBusy}
        error={groupRenameError}
        onClose={() => {
          if (groupRenameBusy) return
          setGroupRename(null)
          setGroupRenameError(null)
        }}
        onConfirm={(name) => { void confirmGroupRename(name) }}
      />
      <DeleteGroupDialog
        target={groupRemoval}
        busy={groupRemoving}
        error={groupRemovalError}
        onClose={() => {
          if (groupRemoving) return
          setGroupRemoval(null)
          setGroupRemovalError(null)
        }}
        onConfirm={() => { void confirmGroupDelete() }}
      />
      <DeleteBotDialog
        entry={botRemoval}
        busy={botRemoving}
        error={botRemovalError}
        onClose={() => {
          if (botRemoving) return
          setBotRemoval(null)
          setBotRemovalError(null)
        }}
        onConfirm={() => { void confirmBotDelete() }}
      />
      <CommandPalette
        open={commandOpen}
        commands={commands}
        onClose={() => setCommandOpen(false)}
      />
      <AttentionDrawer
        open={attentionOpen}
        needsYou={needsYou}
        finished={finished}
        onClose={closeAttention}
        onOpen={openAttentionItem}
        onDismiss={dismissAttentionItem}
      />
      <Dialog
        open={pendingClose !== null}
        title={t('Unsaved changes')}
        description={pendingClose === null
          ? undefined
          : t('{path} has unsaved changes.', { path: pendingClose.path })}
        onClose={cancelCloseTab}
        footer={(
          <>
            <Button variant="ghost" onClick={cancelCloseTab} disabled={closeSaving}>{t('Cancel')}</Button>
            <Button tone="danger" onClick={discardAndCloseTab} disabled={closeSaving}>{t('Discard')}</Button>
            <Button variant="primary" loading={closeSaving} onClick={() => void saveAndCloseTab()}>
              {t('Save')}
            </Button>
          </>
        )}
      >
        {closeError !== null ? (
          <Alert type="error" showIcon message={closeError} />
        ) : (
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('Save your changes before closing this tab.')}
          </p>
        )}
      </Dialog>
      <Dialog
        open={sessionRemoval !== null}
        title={t('Remove session?')}
        description={sessionRemoval?.title}
        onClose={() => {
          if (sessionRemoving) return
          setSessionRemoval(null)
          setSessionRemovalError(null)
        }}
        footer={(
          <>
            <Button
              variant="ghost"
              disabled={sessionRemoving}
              onClick={() => {
                setSessionRemoval(null)
                setSessionRemovalError(null)
              }}
            >
              {t('Cancel')}
            </Button>
            <Button tone="danger" loading={sessionRemoving} onClick={() => void confirmSessionRemoval()}>
              {t('Remove')}
            </Button>
          </>
        )}
      >
        {sessionRemovalError !== null ? (
          <Alert type="error" showIcon message={sessionRemovalError} />
        ) : (
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('The session is deleted. Its worktree and files are kept.')}
          </p>
        )}
      </Dialog>
      <FirstBootSummaryDialog
        state={firstBootState}
        busy={firstBootBusy}
        error={firstBootError}
        onAcknowledge={() => {
          setFirstBootBusy(true)
          setFirstBootError(null)
          acknowledgeContinuity()
            .then(() => {
              setFirstBootState(null)
            })
            .catch((error: unknown) => {
              setFirstBootError(error instanceof Error ? error.message : String(error))
            })
            .finally(() => setFirstBootBusy(false))
        }}
      />
      <QuickOpenDialog
        open={quickOpen}
        hostId={watchHostId}
        worktreeId={watchWorktreeId}
        onOpen={(path, line) => {
          if (watchIdentity === null) return
          openFile(watchIdentity, path, { preview: false, line })
        }}
        onClose={() => setQuickOpen(false)}
      />
    </div>
  )
}
