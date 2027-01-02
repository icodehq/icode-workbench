import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ApiError } from '@shared/client/api/client'
import { ensureBotHomeChat, startFreshBotChat } from '@shared/client/api/bots'
import { cleanupBotWorker, listBotWorkers, stopBotWorker } from '@shared/client/api/workers'
import { getWorktree } from '@shared/client/api/worktrees'
import type { Bot } from '@shared/client/types/bot'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import type { Worktree } from '@shared/client/types/worktree'
import {
  activeWorkerCount,
  canCleanUpWorker,
  isActiveWorker,
  isWaitingWorker,
  workerHasSession,
} from '@shared/bot/worker-status'
import { BotAvatar } from '@shared/bot/BotAvatar'
import { homeHarnessMismatch } from '@shared/bot/bot-harness'
import { botStatusFor, deriveBotActivity } from '@shared/bot/bot-status'
import { HarnessAvatar, harnessLabel } from '@shared/workbench/harness-avatar'
import { ChatSessionPane } from '@shared/session/chat/ChatSessionPane'
import {
  describeSessionActionError,
  runSessionLifecycle,
} from '@shared/session/session-lifecycle'
import type { SessionStatusAction, SessionStatusLabels } from '@shared/session/SessionStatusView'
import { Alert, Button, Dialog, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { FilesIcon, MoreIcon, PlusIcon } from '@shared/workbench/icons'
import { RightSidebar } from '@shared/workbench/RightSidebar'
import { ChatWorkerReportActionsContext } from '@shared/session/chat/transcript/rows/ChatWorkerReportRow'
import { RemoveWorktreeDialog } from '@shared/workbench/actions/RemoveWorktreeDialog'
import { BotWorkerStrip } from './bot/BotWorkerStrip'
import { BotWorkerRequestStack } from './bot/BotWorkerRequestStack'
import { BotHarnessMismatchNotice } from './bot/BotHarnessMismatchNotice'
import { describeBotError } from './bot/form'
import { BotWorkspaceTabs } from './BotWorkspaceTabs'
import {
  readBotWorkspaceState,
  writeBotWorkspaceState,
  type BotSidePanel,
  type BotWorkspaceFileTabs,
} from './bot-workspace-state'
import { BotWorkersBody } from './BotWorkersDock'
import { BotFilesPanel } from './bot/BotFilesPanel'
import { BotFileViewer } from './bot/BotFileViewer'
import { BotFileLinksContext } from '@shared/session/chat/transcript/bot-file-links'
import { useT } from './i18n'

export interface BotWorkspaceProps {
  host: Host
  bot: Bot
  /** Directory chat snapshots, used to reflect row actions (Stop/Resume) instantly. */
  chats: Session[]
  /** Directory worker snapshots, refreshed here while the workspace is open. */
  workers: BotWorker[]
  onChatsChanged: (hostId: string, botId: string, chats: Session[]) => void
  onSessionUpdated: (hostId: string, botId: string, session: Session) => void
  onWorkersChanged: (hostId: string, botId: string, workers: BotWorker[]) => void
  onOpenWorker: (worker: BotWorker, view?: 'session' | 'review') => Promise<void>
  /** The desktop's local host id; only it can reveal paths in the OS file manager. */
  localHostId?: string | null
  onRevealPath?: (absolutePath: string) => void
  onOpenSettings?: () => void
}

function sessionSignature(session: Session): string {
  return [
    session.state,
    session.title,
    session.updatedAt,
    session.resumeAvailable ? '1' : '0',
    session.exitCode ?? '',
    session.exitRequested ? '1' : '0',
    session.permissionMode ?? '',
    session.error?.code ?? '',
    session.error?.message ?? '',
    session.activity?.state ?? '',
    session.activity?.since ?? '',
    session.activity?.unread === true ? '1' : '0',
    session.activity?.attentionKind ?? '',
    session.activity?.outcome ?? '',
  ].join('|')
}

function workersSignature(workers: readonly BotWorker[]): string {
  return workers.map((worker) => [
    worker.id, worker.status, worker.waitReason ?? '', worker.updatedAt,
    worker.report ?? '', worker.error ?? '', worker.sessionId ?? '', worker.worktreeId ?? '',
    worker.cleanedAt ?? '',
  ].join('\u0000')).join('\u0001')
}

function statusBadgeTone(dotTone: 'success' | 'warning' | 'info' | null): 'success' | 'processing' | 'warning' | 'default' {
  if (dotTone === 'info') return 'processing'
  return dotTone ?? 'default'
}

export function BotWorkspace({
  host,
  bot,
  chats,
  workers,
  onChatsChanged,
  onSessionUpdated,
  onWorkersChanged,
  onOpenWorker,
  localHostId = null,
  onRevealPath,
  onOpenSettings,
}: BotWorkspaceProps) {
  const t = useT()
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadNonce, setLoadNonce] = useState(0)
  const [session, setSession] = useState<Session | null>(null)
  const [pending, setPending] = useState<'stop' | 'resume' | null>(null)
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'info'; message: string } | null>(null)
  const [initialWorkspaceState] = useState(() => readBotWorkspaceState(host.id, bot.id))
  const [sidePanel, setSidePanel] = useState<BotSidePanel | null>(initialWorkspaceState.sidePanel)
  const [fileTabs, setFileTabs] = useState<BotWorkspaceFileTabs>(initialWorkspaceState.fileTabs)
  const [workersError, setWorkersError] = useState<string | null>(null)
  const [workerRefreshNonce, setWorkerRefreshNonce] = useState(0)
  const [stoppingWorkerId, setStoppingWorkerId] = useState<string | null>(null)
  const [cleaningWorkerId, setCleaningWorkerId] = useState<string | null>(null)
  const [cleanupTarget, setCleanupTarget] = useState<{ worker: BotWorker; worktree: Worktree } | null>(null)
  const [headerMenu, setHeaderMenu] = useState<MenuAnchor | null>(null)
  const [freshOpen, setFreshOpen] = useState(false)
  const [freshBusy, setFreshBusy] = useState(false)
  const [freshError, setFreshError] = useState<string | null>(null)
  const [freshErrorCode, setFreshErrorCode] = useState<string | null>(null)
  const freshBusyRef = useRef(false)
  const cleanupOpeningRef = useRef(false)
  const requestRef = useRef(0)
  const sessionRef = useRef<Session | null>(null)
  sessionRef.current = session
  const workersRef = useRef<BotWorker[]>(workers)
  workersRef.current = workers
  const onWorkersChangedRef = useRef(onWorkersChanged)
  onWorkersChangedRef.current = onWorkersChanged
  const sidePanelRef = useRef<BotSidePanel | null>(sidePanel)
  sidePanelRef.current = sidePanel
  const fileTabsRef = useRef<BotWorkspaceFileTabs>(fileTabs)
  fileTabsRef.current = fileTabs
  const hostIdRef = useRef(host.id)
  hostIdRef.current = host.id
  const botIdRef = useRef(bot.id)
  botIdRef.current = bot.id

  const persistWorkspace = useCallback(
    (tabs: BotWorkspaceFileTabs, panel: BotSidePanel | null): void => {
      writeBotWorkspaceState(hostIdRef.current, botIdRef.current, { fileTabs: tabs, sidePanel: panel })
    },
    [],
  )

  const updateFileTabs = useCallback((
    updater: (current: BotWorkspaceFileTabs) => BotWorkspaceFileTabs,
  ): void => {
    const current = fileTabsRef.current
    const next = updater(current)
    if (next === current) return
    fileTabsRef.current = next
    setFileTabs(next)
    persistWorkspace(next, sidePanelRef.current)
  }, [persistWorkspace])

  const updateSidePanel = useCallback((panel: BotSidePanel | null): void => {
    const changed = sidePanelRef.current !== panel
    sidePanelRef.current = panel
    setSidePanel(panel)
    if (changed) persistWorkspace(fileTabsRef.current, panel)
  }, [persistWorkspace])

  const workspaceIdentityRef = useRef({ hostId: host.id, botId: bot.id })
  useEffect(() => {
    const previous = workspaceIdentityRef.current
    if (previous.hostId === host.id && previous.botId === bot.id) return
    workspaceIdentityRef.current = { hostId: host.id, botId: bot.id }
    const restored = readBotWorkspaceState(host.id, bot.id)
    fileTabsRef.current = restored.fileTabs
    setFileTabs(restored.fileTabs)
    sidePanelRef.current = restored.sidePanel
    setSidePanel(restored.sidePanel)
  }, [host.id, bot.id])

  const activeWorkers = activeWorkerCount(workers)
  const waitingWorkers = workers.filter(isWaitingWorker).length

  const sessionLabels = useMemo<SessionStatusLabels>(() => ({
    loading: t('Loading session…'),
    loadFailedTitle: t('Session details could not be loaded.'),
    restartFresh: t('Restart fresh'),
    closeTab: t('Close tab'),
    moreActions: t('More actions'),
    retry: t('Retry'),
    remove: t('Remove…'),
    stop: t('Stop'),
    resume: t('Resume'),
    hostOffline: t('The host is offline.'),
  }), [t])

  useEffect(() => {
    const request = ++requestRef.current
    let cancelled = false
    setPhase('loading')
    setLoadError(null)
    setSession(null)
    sessionRef.current = null
    setFeedback(null)
    setHeaderMenu(null)
    setFreshOpen(false)
    setFreshError(null)
    setFreshErrorCode(null)
    async function open(): Promise<void> {
      try {
        const result = await ensureBotHomeChat(host.id, bot.id)
        if (cancelled || request !== requestRef.current) return
        const next = result.session
        sessionRef.current = next
        setSession(next)
        setPhase('ready')
        onChatsChanged(host.id, bot.id, [next])
        if (result.warnings !== null && result.warnings.length > 0) {
          setFeedback({ tone: 'info', message: result.warnings.join(' · ') })
        }
      } catch (cause) {
        if (cancelled || request !== requestRef.current) return
        setLoadError(describeBotError(cause, t('The chat could not be opened.'), t))
        setPhase('error')
      }
    }
    void open()
    return () => { cancelled = true }
  }, [bot.id, host.id, loadNonce, onChatsChanged, t])

  // Reflect lifecycle changes made from the sidebar row (Stop / Resume).
  useEffect(() => {
    if (phase !== 'ready') return
    const current = sessionRef.current
    if (current === null) return
    const incoming = chats.find((entry) => entry.id === current.id)
    if (incoming === undefined) return
    if (sessionSignature(current) === sessionSignature(incoming)) return
    sessionRef.current = incoming
    setSession(incoming)
  }, [chats, phase])

  useEffect(() => {
    let cancelled = false
    function apply(list: BotWorker[]): void {
      if (workersSignature(list) !== workersSignature(workersRef.current)) {
        onWorkersChangedRef.current(host.id, bot.id, list)
      }
    }
    async function refresh(): Promise<void> {
      try {
        const result = await listBotWorkers(host.id, bot.id)
        if (cancelled) return
        apply(result.workers)
        setWorkersError(null)
      } catch (cause) {
        if (cancelled) return
        setWorkersError(cause instanceof Error && cause.message !== '' ? cause.message : t('Workers could not be loaded.'))
      }
    }
    void refresh()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void refresh()
    }, 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [bot.id, host.id, t, workerRefreshNonce])

  function applySession(next: Session): void {
    sessionRef.current = next
    setSession(next)
    onSessionUpdated(host.id, bot.id, next)
  }

  const handleSnapshot = useCallback((incoming: Session): void => {
    const current = sessionRef.current
    if (current !== null && current.id === incoming.id && sessionSignature(current) === sessionSignature(incoming)) {
      return
    }
    sessionRef.current = incoming
    setSession(incoming)
    onSessionUpdated(host.id, bot.id, incoming)
  }, [bot.id, host.id, onSessionUpdated])

  async function runLifecycle(action: 'stop' | 'resume'): Promise<void> {
    const current = sessionRef.current
    if (current === null || pending !== null) return
    setPending(action)
    setFeedback(null)
    try {
      const result = await runSessionLifecycle(action, host.id, current.id)
      applySession(result.session)
      if (result.warnings !== null && result.warnings.length > 0) {
        setFeedback({ tone: 'info', message: result.warnings.join(' · ') })
      }
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeSessionActionError(
          action,
          current.title.trim() !== '' ? current.title : bot.name,
          cause,
          t,
        ),
      })
    } finally {
      setPending(null)
    }
  }

  function handlePaneAction(action: SessionStatusAction): void {
    if (action === 'stop' || action === 'resume') void runLifecycle(action)
  }

  function applyReplacedSession(next: Session): void {
    sessionRef.current = next
    setSession(next)
    updateFileTabs((current) => (current.active === null ? current : { ...current, active: null }))
    onChatsChanged(host.id, bot.id, [next])
    onSessionUpdated(host.id, bot.id, next)
    setWorkerRefreshNonce((value) => value + 1)
  }

  async function confirmStartFresh(): Promise<void> {
    if (freshBusyRef.current) return
    freshBusyRef.current = true
    setFreshBusy(true)
    setFreshError(null)
    setFreshErrorCode(null)
    setFeedback(null)
    try {
      const result = await startFreshBotChat(host.id, bot.id)
      applyReplacedSession(result.session)
      setFreshOpen(false)
      if (result.warnings !== null && result.warnings.length > 0) {
        setFeedback({ tone: 'info', message: result.warnings.join(' · ') })
      }
    } catch (cause) {
      setFreshErrorCode(cause instanceof ApiError ? cause.code : null)
      setFreshError(describeBotError(cause, t('Could not start a fresh conversation.'), t))
    } finally {
      freshBusyRef.current = false
      setFreshBusy(false)
    }
  }

  async function openWorker(worker: BotWorker, view: 'session' | 'review' = 'session'): Promise<void> {
    if (!workerHasSession(worker)) return
    setFeedback(null)
    try {
      await onOpenWorker(worker, view)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: cause instanceof Error && cause.message !== ''
          ? cause.message
          : t('Could not open the worker session.'),
      })
    }
  }

  function applyWorkers(next: BotWorker[]): void {
    workersRef.current = next
    onWorkersChangedRef.current(host.id, bot.id, next)
  }

  function handleWorkerUpdated(worker: BotWorker): void {
    applyWorkers(workersRef.current.map((entry) => (entry.id === worker.id ? worker : entry)))
  }

  async function stopWorker(worker: BotWorker): Promise<void> {
    if (stoppingWorkerId !== null) return
    setStoppingWorkerId(worker.id)
    setFeedback(null)
    try {
      const result = await stopBotWorker(host.id, bot.id, worker.id)
      handleWorkerUpdated(result.worker)
      setWorkerRefreshNonce((value) => value + 1)
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: cause instanceof Error && cause.message !== ''
          ? cause.message
          : t('The worker could not be stopped.'),
      })
    } finally {
      setStoppingWorkerId(null)
    }
  }

  async function openCleanup(worker: BotWorker): Promise<void> {
    if (cleanupOpeningRef.current || cleanupTarget !== null) return
    if (!canCleanUpWorker(worker)) return
    const worktreeId = worker.worktreeId
    if (worktreeId === undefined || worktreeId === '') return
    cleanupOpeningRef.current = true
    setCleaningWorkerId(worker.id)
    setFeedback(null)
    try {
      const result = await getWorktree(worker.hostId, worktreeId)
      setCleanupTarget({ worker, worktree: result.worktree })
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeBotError(cause, t('The worktree could not be loaded.'), t),
      })
    } finally {
      cleanupOpeningRef.current = false
      setCleaningWorkerId(null)
    }
  }

  function toggleSidePanel(panel: BotSidePanel): void {
    updateSidePanel(sidePanelRef.current === panel ? null : panel)
  }

  const openBotFile = useCallback((path: string): void => {
    updateFileTabs((current) => {
      const exists = current.open.includes(path)
      if (exists && current.active === path) return current
      return {
        open: exists ? current.open : [...current.open, path],
        active: path,
      }
    })
  }, [updateFileTabs])

  const closeBotFile = useCallback((path: string): void => {
    updateFileTabs((current) => {
      if (!current.open.includes(path)) return current
      const open = current.open.filter((entry) => entry !== path)
      let active = current.active
      if (active === path) {
        if (open.length === 0) {
          active = null
        } else {
          const index = current.open.indexOf(path)
          active = open[Math.min(index, open.length - 1)] ?? open[0] ?? null
        }
      }
      return { open, active }
    })
  }, [updateFileTabs])

  const showBotChat = useCallback((): void => {
    updateFileTabs((current) => (current.active === null ? current : { ...current, active: null }))
  }, [updateFileTabs])

  const botFileLinks = useMemo(() => ({
    openFile: openBotFile,
    refuse: (rawPath: string) => {
      setFeedback({
        tone: 'error' as const,
        message: t('{path} isn’t in this bot’s workspace.', { path: rawPath }),
      })
    },
  }), [openBotFile, t])

  const reportActions = {
    openWorker: (workerId: string, view: 'session' | 'review') => {
      const worker = workersRef.current.find((entry) => entry.id === workerId)
      if (worker !== undefined) void openWorker(worker, view)
    },
    canOpen: (workerId: string) => {
      const worker = workersRef.current.find((entry) => entry.id === workerId)
      return worker !== undefined && workerHasSession(worker)
    },
    canReview: (workerId: string) => {
      const worker = workersRef.current.find((entry) => entry.id === workerId)
      return worker !== undefined && workerHasSession(worker)
        && worker.worktreeId !== undefined && worker.worktreeId !== ''
        && worker.status !== 'starting' && worker.status !== 'running'
    },
    cleanUp: (workerId: string) => {
      const worker = workersRef.current.find((entry) => entry.id === workerId)
      if (worker !== undefined) void openCleanup(worker)
    },
    canCleanUp: (workerId: string) => {
      const worker = workersRef.current.find((entry) => entry.id === workerId)
      return worker !== undefined && canCleanUpWorker(worker)
    },
  }

  const status = botStatusFor(deriveBotActivity(session !== null ? [session] : chats))
  const statusLabel = t(status.labelKey)
  const headerMenuItems: MenuItem[] = [
    {
      key: 'start-fresh',
      label: t('Start fresh…'),
      icon: <PlusIcon className="h-3.5 w-3.5" />,
      disabled: freshBusy,
      onSelect: () => {
        setHeaderMenu(null)
        setFreshError(null)
        setFreshErrorCode(null)
        setFreshOpen(true)
      },
    },
  ]

  const emptyContent = (
    <div className="chat-empty">
      <BotAvatar
        sprite={bot.avatarSprite}
        accent={bot.avatarAccent}
        shape={bot.avatarShape}
        color={bot.avatarColor}
        name={bot.name}
        role={bot.role}
        seed={bot.id}
        variant="full"
        className="h-10 w-10"
      />
      <h2>{t('What should {name} work on?', { name: bot.name })}</h2>
      <p>{t('Ask in plain language. Files created here stay in this bot’s workspace.')}</p>
    </div>
  )

  return (
    <section className="flex min-h-0 min-w-0 flex-1 gap-2" aria-label={t('Bot workspace')}>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-line bg-panel">
      {phase === 'loading' ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-[12px] text-muted">
          {t('Opening chat…')}
        </div>
      ) : phase === 'error' ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <strong className="text-[13px] font-semibold text-ink">{t('Could not open this bot chat.')}</strong>
          <p className="max-w-[28rem] text-[11.5px] leading-relaxed text-muted">{loadError}</p>
          <Button size="sm" onClick={() => setLoadNonce((value) => value + 1)}>{t('Retry')}</Button>
        </div>
      ) : (
        <>
          <header className="flex h-11 shrink-0 items-center gap-2.5 border-b border-line bg-panel px-4">
            <BotAvatar
              sprite={bot.avatarSprite}
              accent={bot.avatarAccent}
              shape={bot.avatarShape}
              color={bot.avatarColor}
              name={bot.name}
              role={bot.role}
              seed={bot.id}
              variant="compact"
              className="h-6 w-6 shrink-0"
            />
            <span className="min-w-0 truncate text-[13px] font-semibold tracking-[-0.005em] text-ink">
              {bot.name}
            </span>
            {session !== null ? (
              <span
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel-raised/50 px-1.5 py-0.5 text-[10.5px] text-muted"
                title={t('Current chat agent: {agent}', { agent: harnessLabel(session.harness) })}
                aria-label={t('Current chat agent: {agent}', { agent: harnessLabel(session.harness) })}
              >
                <HarnessAvatar harness={session.harness} size={14} />
                <span>{harnessLabel(session.harness)}</span>
              </span>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-pressed={sidePanel === 'activity'}
                aria-label={t('Activity')}
                title={t('Activity')}
                onClick={() => toggleSidePanel('activity')}
                className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  sidePanel === 'activity' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
                }`}
              >
                <span>{t('Activity')}</span>
                {workers.length > 0 ? (
                  <span
                    className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9px] tabular-nums ${
                      waitingWorkers > 0
                        ? 'bg-warning/15 text-warning'
                        : activeWorkers > 0
                          ? 'bg-brand/15 text-ink'
                          : 'bg-panel-raised text-muted'
                    }`}
                  >
                    {activeWorkers > 0 ? activeWorkers : workers.length}
                  </span>
                ) : null}
                {waitingWorkers > 0 ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
                ) : null}
              </button>
              <button
                type="button"
                aria-pressed={sidePanel === 'files'}
                aria-label={t('Files')}
                title={t('Files')}
                onClick={() => toggleSidePanel('files')}
                className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  sidePanel === 'files' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
                }`}
              >
                <FilesIcon className="h-3.5 w-3.5" />
                <span>{t('Files')}</span>
              </button>
              <button
                type="button"
                aria-label={t('More actions')}
                title={t('More actions')}
                aria-haspopup="menu"
                aria-expanded={headerMenu !== null}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  setHeaderMenu({
                    x: rect.left,
                    y: rect.bottom,
                    element: event.currentTarget,
                  })
                }}
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  headerMenu !== null ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
                }`}
              >
                <MoreIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </header>
          {session !== null && homeHarnessMismatch(bot.harness, session) !== null ? (
            <div className="shrink-0 px-3 py-1.5">
              <BotHarnessMismatchNotice
                hostId={host.id}
                bot={bot}
                chat={session}
                onOpenSettings={onOpenSettings}
                onRepaired={(nextSession) => {
                  applyReplacedSession(nextSession)
                  setFeedback(null)
                }}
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
          {fileTabs.open.length > 0 ? (
            <BotWorkspaceTabs
              openFiles={fileTabs.open}
              activeFile={fileTabs.active}
              chatStatusTone={statusBadgeTone(status.dotTone)}
              chatStatusLabel={statusLabel}
              onSelectChat={showBotChat}
              onSelectFile={openBotFile}
              onCloseFile={closeBotFile}
            />
          ) : null}
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className={fileTabs.active === null ? 'relative flex min-h-0 min-w-0 flex-1 flex-col' : 'hidden'}>
              {session !== null ? (
                <ChatWorkerReportActionsContext.Provider value={reportActions}>
                  <BotFileLinksContext.Provider value={botFileLinks}>
                    <ChatSessionPane
                      key={session.id}
                      hostId={host.id}
                      sessionId={session.id}
                      title={t('Home Chat')}
                      visible={fileTabs.active === null}
                      isAdmin={false}
                      sessionState={session.state}
                      workspaceRoot={bot.workspacePath}
                      pendingAction={pending}
                      allowRestart={false}
                      allowRemove={false}
                      terminalPlaceholder="Resume chat to continue"
                      emptyContent={emptyContent}
                      containerDock={(
                        <>
                          <BotWorkerStrip
                            workers={workers.filter(isActiveWorker)}
                            stoppingId={stoppingWorkerId}
                            onOpenWorker={(worker) => { void openWorker(worker) }}
                            onStopWorker={(worker) => { void stopWorker(worker) }}
                          />
                          <BotWorkerRequestStack
                            hostId={host.id}
                            botId={bot.id}
                            botName={bot.name}
                            coordinatorApprovals={bot.coordinatorApprovals === true}
                            workers={workers}
                            onWorkerUpdated={handleWorkerUpdated}
                            onRefresh={() => setWorkerRefreshNonce((value) => value + 1)}
                          />
                        </>
                      )}
                      labels={sessionLabels}
                      translate={t}
                      onSessionSnapshot={handleSnapshot}
                      onAction={handlePaneAction}
                    />
                  </BotFileLinksContext.Provider>
                </ChatWorkerReportActionsContext.Provider>
              ) : null}
            </div>
            {fileTabs.active !== null ? (
              <BotFileViewer
                key={`${host.id}:${bot.id}:${fileTabs.active}`}
                hostId={host.id}
                botId={bot.id}
                path={fileTabs.active}
                workspacePath={bot.workspacePath}
                localHostId={localHostId}
                onOpenFile={openBotFile}
                onRevealPath={onRevealPath}
              />
            ) : null}
          </div>
        </>
      )}
      </section>
      {phase === 'ready' && sidePanel !== null ? (
        <RightSidebar
          label={t('Bot sidebar')}
          tabs={[
            {
              key: 'activity',
              label: t('Activity'),
              dot: waitingWorkers > 0,
              count: activeWorkers > 0 ? activeWorkers : workers.length > 0 ? workers.length : undefined,
            },
            { key: 'files', label: t('Files'), icon: <FilesIcon className="h-3.5 w-3.5" /> },
          ]}
          active={sidePanel}
          onSelect={(key) => updateSidePanel(key === 'activity' ? 'activity' : 'files')}
          onClose={() => updateSidePanel(null)}
          closeLabel={t('Close side panel')}
          resizeLabel={t('Resize sidebar')}
          widthKey="icode.bot.sidebarWidth"
          content={{
            activity: (
              <BotWorkersBody
                botName={bot.name}
                workers={workers}
                error={workersError}
                stoppingId={stoppingWorkerId}
                cleaningId={cleaningWorkerId}
                onOpenWorker={(worker) => { void openWorker(worker) }}
                onStopWorker={(worker) => { void stopWorker(worker) }}
                onCleanUpWorker={(worker) => { void openCleanup(worker) }}
                onRetry={() => setWorkerRefreshNonce((value) => value + 1)}
              />
            ),
            files: (
              <BotFilesPanel
                hostId={host.id}
                botId={bot.id}
                botName={bot.name}
                workspacePath={bot.workspacePath}
                active={sidePanel === 'files'}
                activePath={fileTabs.active}
                localHostId={localHostId}
                onOpenFile={openBotFile}
                onRevealPath={onRevealPath}
              />
            ),
          }}
        />
      ) : null}
      {cleanupTarget !== null ? (
        <RemoveWorktreeDialog
          open
          hostId={cleanupTarget.worker.hostId}
          repoLabel={cleanupTarget.worker.repoName || cleanupTarget.worktree.path}
          worktree={cleanupTarget.worktree}
          title={t('Clean up worker')}
          description={[cleanupTarget.worker.title, cleanupTarget.worker.repoName]
            .filter((value) => value !== '')
            .join(' · ')}
          confirmLabel={t('Clean up')}
          describeError={(cause) => describeBotError(cause, t('The worker could not be cleaned up.'), t)}
          confirmRemoval={async (deleteBranch) => {
            const target = cleanupTarget
            const result = await cleanupBotWorker(host.id, bot.id, target.worker.id, deleteBranch)
            handleWorkerUpdated(result.worker)
            setWorkerRefreshNonce((value) => value + 1)
            return undefined
          }}
          onClose={() => setCleanupTarget(null)}
          onRemoved={() => setCleanupTarget(null)}
        />
      ) : null}
      <Menu
        open={headerMenu !== null}
        anchor={headerMenu}
        items={headerMenuItems}
        onClose={() => setHeaderMenu(null)}
        ariaLabel={t('Chat actions')}
      />
      <Dialog
        open={freshOpen}
        title={t('Start fresh?')}
        onClose={() => {
          if (freshBusy) return
          setFreshOpen(false)
          setFreshError(null)
          setFreshErrorCode(null)
        }}
        footer={(
          <>
            <Button
              variant="ghost"
              disabled={freshBusy}
              onClick={() => {
                setFreshOpen(false)
                setFreshError(null)
                setFreshErrorCode(null)
              }}
            >
              {t('Cancel')}
            </Button>
            <Button variant="primary" loading={freshBusy} onClick={() => { void confirmStartFresh() }}>
              {t('Start fresh')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('A new conversation will start.')}
          </p>
          <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {t('The current conversation will be archived. It is kept in storage but hidden from this bot.')}
          </div>
          {freshError !== null ? <Alert type="error" showIcon message={freshError} /> : null}
          {freshErrorCode === 'provider_invalid' && onOpenSettings !== undefined ? (
            <div>
              <Button
                size="sm"
                variant="link"
                disabled={freshBusy}
                onClick={() => {
                  setFreshOpen(false)
                  setFreshError(null)
                  setFreshErrorCode(null)
                  onOpenSettings()
                }}
              >
                {t('Open Bot settings')}
              </Button>
            </div>
          ) : null}
        </div>
      </Dialog>
    </section>
  )
}
