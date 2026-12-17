import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from './state/AuthProvider'
import { Button, Dialog, Tabs, Alert } from './components/ui'
import { Brand } from './components/Brand'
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
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { listProviders } from '@shared/client/api/providers'
import { removeSession } from '@shared/client/api/sessions'
import { ApiError } from '@shared/client/api/client'
import { describeSessionActionError, runSessionLifecycle } from '@shared/session/session-lifecycle'
import type { SessionStatusAction } from '@shared/session/SessionStatusView'
import { WorkspaceSurface } from '@shared/workbench/WorkspaceSurface'
import { SessionIcon } from '@shared/workbench/icons'
import { activeTab, type OpenDiffInput, type SessionTabIdentity, type WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { useWorkspaceTabs } from '@shared/workbench/use-workspace-tabs'
import {
  bufferKey,
  fileBuffers,
  isBufferDirty,
} from '@shared/workbench/files/file-buffers'
import { invalidateFileIndex } from '@shared/files/quick-open'
import { FilesWatchController, type FilesWatchBatch } from '@shared/workbench/files/files-watch-controller'
import type { FileTreeSync } from '@shared/workbench/files/file-tree-sync'
import { getWorktreeStatusStore } from '@shared/workbench/worktree-status-store'
import { FileImportController } from '@shared/workbench/files/file-import-controller'
import { parentPathOf } from '@shared/workbench/files/file-paths'
import { LanguageToggle } from './components/LanguageToggle'
import { useT } from './i18n'
import { QuickOpenDialog } from '@shared/workbench/files/QuickOpenDialog'
import { HotExitKeeper } from '@shared/workbench/files/HotExitKeeper'
import type { HistoryFocus } from '@shared/workbench/files/HistoryPanel'
import type { RestorableFileTabs } from '@shared/workbench/workspace-tabs'
import { AccountPage } from './pages/AccountPage'
import { ProvidersPage } from './pages/ProvidersPage'
import { UsersPage } from './pages/UsersPage'

type AppView = 'workbench' | 'settings'
type SettingsView = 'account' | 'providers' | 'users'

export function AppShell() {
  const t = useT()
  const { state, logout } = useAuth()
  const [view, setView] = useState<AppView>('workbench')
  const [settingsView, setSettingsView] = useState<SettingsView>('account')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [activeSelection, setActiveSelection] = useState<WorkbenchSelection | null>(null)
  const [providers, setProviders] = useState<Provider[]>([])
  const [inspectorOpen, setInspectorOpen] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true
    }
    return window.matchMedia('(min-width: 1280px)').matches
  })
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>('files')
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
  const hostTreeApiRef = useRef<HostTreeApi | null>(null)
  const importControllerRef = useRef<FileImportController | null>(null)
  if (importControllerRef.current === null) importControllerRef.current = new FileImportController()
  const importController = importControllerRef.current
  useEffect(() => () => { importController.dispose() }, [importController])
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

  const watchTab = view === 'settings' ? null : activeTab(workspace.state)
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
  const syncFiles = useCallback((): void => {
    if (watchHostId === '') return
    void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId)
    treeSyncRef.current?.refreshAll()
    invalidateFileIndex(watchHostId, watchWorktreeId)
    setDiffRevision((current) => current + 1)
  }, [watchHostId, watchRepoId, watchWorktreeId])

  const invalidateWatchStatus = useCallback((immediate = false): void => {
    if (watchHostId === '') return
    getWorktreeStatusStore().invalidate(
      { hostId: watchHostId, worktreeId: watchWorktreeId },
      { immediate },
    )
  }, [watchHostId, watchWorktreeId])

  const handleWatchBatch = useCallback((batch: FilesWatchBatch): void => {
    if (watchHostId === '') return
    void fileBuffers.reconcile(watchHostId, watchRepoId, watchWorktreeId)
    treeSyncRef.current?.applyWatchBatch(batch)
    invalidateFileIndex(watchHostId, watchWorktreeId)
    setDiffRevision((current) => current + 1)
    invalidateWatchStatus()
  }, [invalidateWatchStatus, watchHostId, watchRepoId, watchWorktreeId])

  const handleWatchSync = useCallback((): void => {
    syncFiles()
    invalidateWatchStatus(true)
  }, [invalidateWatchStatus, syncFiles])

  useEffect(() => {
    if (watchHostId === '' || view === 'settings') {
      return
    }
    const controller = new FilesWatchController({
      hostId: watchHostId,
      worktreeId: watchWorktreeId,
      onEvent: handleWatchBatch,
      onSync: handleWatchSync,
    })
    watchRef.current = controller
    controller.start()
    return () => {
      controller.stop()
      watchRef.current = null
    }
  }, [handleWatchBatch, handleWatchSync, view, watchHostId, watchWorktreeId])

  useEffect(() => {
    watchRef.current?.setRoots(watchRoots)
    // The root key is the stable identity of the watched directory set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchRootsKey])

  const handleTreeSyncReady = useCallback((sync: FileTreeSync | null): void => {
    treeSyncRef.current = sync
  }, [])

  const handleHotExitRestore = useCallback((snapshot: RestorableFileTabs): void => {
    workspace.restoreFileTabs(snapshot)
    if (snapshot.activeWorktreeKey !== null) setSelectedKey(snapshot.activeWorktreeKey)
  }, [workspace.restoreFileTabs])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const command = event.metaKey || event.ctrlKey
      if (!command || event.altKey || view === 'settings') return
      const key = event.key.toLowerCase()
      if (!event.shiftKey) {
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
  }, [view, watchHostId, watchWorktreeId, workspace.state])

  useEffect(() => () => {
    if (inspectorCloseTimer.current !== null) {
      window.clearTimeout(inspectorCloseTimer.current)
    }
  }, [])

  useEffect(() => {
    if (state.phase !== 'ready') return
    let cancelled = false
    listProviders()
      .then((result) => {
        if (!cancelled) setProviders(result.providers)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [state.phase])

  if (state.phase !== 'ready') {
    return null
  }
  const user = state.user
  const isAdmin = user.role === 'admin'
  const settingsItems = [
    { key: 'account', label: t('Account') },
    ...(isAdmin ? [{ key: 'providers', label: t('Providers') }] : []),
    ...(isAdmin ? [{ key: 'users', label: t('Users') }] : []),
  ]
  const settingsOpen = view === 'settings'
  const activeWorkspaceTab = settingsOpen ? null : activeTab(workspace.state)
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
    setView('workbench')
    setSelectedKey(worktreeKey(identity.hostId, identity.repoId, identity.worktreeId))
    workspace.openDiff(identity, input)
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

  function openFilesBrowser(hostId: string, repoId: string, worktreeId: string): void {
    setView('workbench')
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
    setView('workbench')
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
      setView('workbench')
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
      setView('workbench')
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

  function handleHostRevoked(host: Host): void {
    const result = workspace.removeHost(host.id)
    const selectedInHost = selectedKey === `host:${host.id}`
      || (selectedKey?.startsWith(`repo:${host.id}:`) ?? false)
      || (selectedKey?.startsWith(`worktree:${host.id}:`) ?? false)
      || (selectedKey?.startsWith(`session:${host.id}:`) ?? false)
    if (result.activeClosed || selectedInHost) setSelectedKey(null)
  }

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] bg-canvas text-ink md:h-screen md:grid-cols-[clamp(300px,18vw,360px)_minmax(0,1fr)] md:grid-rows-1 md:overflow-hidden">
      <aside className="workbench-sidebar flex max-h-[50dvh] flex-col border-b border-line bg-panel md:h-screen md:max-h-none md:border-b-0 md:border-r">
        <div className="flex h-11 shrink-0 items-center border-b border-line px-4">
          <Brand />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <HostTree
            apiRef={hostTreeApiRef}
            selectedKey={selectedKey}
            activeSessionId={activeSessionId}
            isAdmin={isAdmin}
            onSessionAction={handleSessionAction}
            onWorktreeRemoved={handleWorktreeRemoved}
            onRepositoryRemoved={handleRepositoryRemoved}
            onHostRevoked={handleHostRevoked}
            onOpenFiles={(selection) => openFilesBrowser(
              selection.host.id,
              selection.repo.id,
              selection.worktree.id,
            )}
            onSelectionChange={setActiveSelection}
            onSelect={(next) => {
              if (next === null) {
                setSelectedKey(null)
                return
              }
              setSelectedKey(selectionKey(next))
              setView('workbench')
              workspace.handleTreeSelection(next)
            }}
          />
        </div>

        <div className="space-y-2 border-t border-line p-3">
          <div className="min-w-0">
            <p className="truncate text-sm text-ink">{user.name}</p>
            <p className="truncate text-xs text-muted">{user.username}</p>
          </div>
          <div>
            <Button block variant="ghost" onClick={inspectorOpen ? closeInspector : showInspector}>
              <span className="w-full text-left">
                {inspectorOpen ? t('Hide inspector') : t('Show inspector')}
              </span>
            </Button>
          </div>
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] text-muted">{t('Language')}</span>
            <LanguageToggle />
          </div>
          <Button
            block
            variant="ghost"
            onClick={() => setView(settingsOpen ? 'workbench' : 'settings')}
          >
            <span className="w-full text-left">{settingsOpen ? t('Back to workbench') : t('Settings')}</span>
          </Button>
          <Button block variant="ghost" onClick={() => void logout()}>
            <span className="w-full text-left">{t('Sign out')}</span>
          </Button>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 md:h-screen">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className={settingsOpen ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
          <HotExitKeeper state={workspace.state} onRestore={handleHotExitRestore} />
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
            visible={!settingsOpen}
            onActivateTab={activateTab}
            onReorderTab={workspace.reorderTab}
            onCloseTab={closeTab}
            onCloseTabs={closeTabs}
            onTabState={workspace.setTabState}
            onPinTab={workspace.pinTab}
            onFilesChanged={syncFiles}
            isAdmin={isAdmin}
            onSessionAction={(action, identity, title) => {
              void handleSessionTabAction(action, identity, title)
            }}
            onSessionSnapshot={(identity, session) => {
              workspace.applySessionSnapshot(identity, session)
            }}
            pendingSessionId={sessionActionPending?.sessionId ?? null}
            pendingAction={sessionActionPending?.action ?? null}
            statusIllustration={<SessionIcon className="h-5 w-5" />}
            scmRefreshKey={diffRevision}
            onShowHistory={showHistory}
            onOpenFile={(identity, path) => openFile(identity, path, { preview: true })}
            onBrowseFiles={(identity) => openFilesBrowser(
              identity.hostId,
              identity.repoId,
              identity.worktreeId,
            )}
          />
        </div>
        {settingsOpen ? (
          <div className="auth-enter flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-6 pb-3 pt-6 md:px-10 md:pt-8">
              <h1 className="text-2xl font-semibold tracking-tight">{t('Settings')}</h1>
            </div>
            <Tabs
              items={settingsItems}
              activeKey={settingsView}
              onChange={(key) => setSettingsView(key as SettingsView)}
              ariaLabel={t('Settings views')}
              className="shrink-0 px-3 md:px-7"
            />
            <div className="min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
              {settingsView === 'users' && isAdmin
                ? <UsersPage />
                : settingsView === 'providers' && isAdmin
                  ? <ProvidersPage />
                  : <AccountPage />}
            </div>
          </div>
        ) : null}
        </div>
        {!settingsOpen && (inspectorOpen || inspectorClosing) ? (
          <>
            <div
              aria-hidden="true"
              data-state={inspectorClosing ? 'closing' : 'open'}
              className="inspector-backdrop fixed inset-0 z-30 xl:hidden"
              onClick={closeInspector}
            />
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
              onShowHistory={showHistory}
              historyFocus={historyFocus}
              onPathRenamed={handleFilePathRenamed}
              onPathsRemoved={handleFilesRemoved}
              onRootsChange={setTreeRoots}
              onSyncReady={handleTreeSyncReady}
              importController={importController}
              onOpenTerminal={handleOpenTerminal}
              onFilesChanged={syncFiles}
              activeFilePath={activeFilePath}
              activeFileIdentity={activeFileIdentity}
              drawerState={inspectorClosing ? 'closing' : 'open'}
              onClose={closeInspector}
            />
          </>
        ) : null}
      </main>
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
