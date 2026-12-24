import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createBotChat, ensureBotHomeChat, listBotChats } from '@shared/client/api/bots'
import { listBotWorkers, stopBotWorker } from '@shared/client/api/workers'
import type { Bot } from '@shared/client/types/bot'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import {
  activeWorkerCount,
  activeWorkersForChat,
  botChatTabTone,
  isActiveWorker,
  isWaitingWorker,
  workerHasSession,
} from '@shared/bot/worker-status'
import { BotAvatar } from '@shared/bot/BotAvatar'
import { botChatAction } from '@shared/bot/bot-status'
import { ChatSessionPane } from '@shared/session/chat/ChatSessionPane'
import {
  describeSessionActionError,
  runSessionLifecycle,
} from '@shared/session/session-lifecycle'
import type { SessionTranslate } from '@shared/session/session-status'
import type { SessionStatusAction, SessionStatusLabels } from '@shared/session/SessionStatusView'
import { Alert, Badge, Button, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { sessionStateLabel } from '@shared/workbench/tree-model'
import { CloseIcon, PlusIcon, ResumeIcon, StopIcon } from '@shared/workbench/icons'
import { ChatWorkerReportActionsContext } from '@shared/session/chat/transcript/rows/ChatWorkerReportRow'
import { BotWorkerStrip } from './bot/BotWorkerStrip'
import { BotWorkerRequestStack } from './bot/BotWorkerRequestStack'
import { describeBotError } from './bot/form'
import { BotWorkersDock } from './BotWorkersDock'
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
  initialChatId?: string | null
  onActiveChatChange?: (chatId: string) => void
}

interface BotChatTab {
  sessionId: string
  title: string
  home: boolean
  session: Session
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

function tabTitle(tab: BotChatTab, translate: SessionTranslate): string {
  return tab.home ? translate('Chat') : tab.title
}

function workersSignature(workers: readonly BotWorker[]): string {
  return workers.map((worker) => [
    worker.id, worker.status, worker.waitReason ?? '', worker.updatedAt,
    worker.report ?? '', worker.error ?? '', worker.sessionId ?? '', worker.worktreeId ?? '',
  ].join('\u0000')).join('\u0001')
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
  initialChatId = null,
  onActiveChatChange,
}: BotWorkspaceProps) {
  const t = useT()
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadNonce, setLoadNonce] = useState(0)
  const [tabs, setTabs] = useState<BotChatTab[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pending, setPending] = useState<{ sessionId: string; action: 'stop' | 'resume' } | null>(null)
  const [creating, setCreating] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'info'; message: string } | null>(null)
  const [workersOpen, setWorkersOpen] = useState(false)
  const [workersError, setWorkersError] = useState<string | null>(null)
  const [workerRefreshNonce, setWorkerRefreshNonce] = useState(0)
  const [stoppingWorkerId, setStoppingWorkerId] = useState<string | null>(null)
  const [tabMenu, setTabMenu] = useState<{ sessionId: string; anchor: MenuAnchor } | null>(null)
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const requestRef = useRef(0)
  const tabsRef = useRef<BotChatTab[]>([])
  tabsRef.current = tabs
  const workersRef = useRef<BotWorker[]>(workers)
  workersRef.current = workers
  const onWorkersChangedRef = useRef(onWorkersChanged)
  onWorkersChangedRef.current = onWorkersChanged
  const onActiveChatChangeRef = useRef(onActiveChatChange)
  onActiveChatChangeRef.current = onActiveChatChange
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
    setTabs([])
    setActiveId(null)
    setFeedback(null)
    async function open(): Promise<void> {
      try {
        const homeResult = await ensureBotHomeChat(host.id, bot.id)
        if (cancelled || request !== requestRef.current) return
        const list = await listBotChats(host.id, bot.id)
        if (cancelled || request !== requestRef.current) return
        const listed = list.sessions.some((session) => session.id === homeResult.session.id)
          ? list.sessions.map((session) => (
            session.id === homeResult.session.id ? homeResult.session : session
          ))
          : [homeResult.session, ...list.sessions]
        const home = listed.find((session) => session.botHome === true) ?? homeResult.session
        const ordered = [home, ...listed.filter((session) => session.id !== home.id)]
        const initialTabs = ordered.map((session) => ({
          sessionId: session.id,
          title: session.botHome === true ? 'Chat' : session.title,
          home: session.botHome === true,
          session,
        }))
        setTabs(initialTabs)
        const preferred = initialChatId !== null && initialChatId !== ''
          && initialTabs.some((tab) => tab.sessionId === initialChatId)
          ? initialChatId
          : home.id
        setActiveId(preferred)
        setPhase('ready')
        onChatsChanged(host.id, bot.id, ordered)
      } catch (cause) {
        if (cancelled || request !== requestRef.current) return
        setLoadError(describeBotError(cause, t('The chat could not be opened.'), t))
        setPhase('error')
      }
    }
    void open()
    return () => { cancelled = true }
  }, [bot.id, host.id, initialChatId, loadNonce, onChatsChanged, t])

  // Reflect lifecycle changes made from the sidebar row (Stop / Resume) in open tabs.
  useEffect(() => {
    if (phase !== 'ready' || chats.length === 0) return
    setTabs((current) => {
      let changed = false
      const next = current.map((tab) => {
        const incoming = chats.find((session) => session.id === tab.sessionId)
        if (incoming === undefined) return tab
        if (sessionSignature(tab.session) === sessionSignature(incoming)) return tab
        changed = true
        return {
          ...tab,
          title: tab.home ? tab.title : (incoming.title.trim() !== '' ? incoming.title : tab.title),
          session: incoming,
        }
      })
      return changed ? next : current
    })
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

  useEffect(() => {
    if (activeId === null) return
    onActiveChatChangeRef.current?.(activeId)
    const element = tabRefs.current.get(activeId)
    element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeId])

  function applySession(session: Session): void {
    const update = (tab: BotChatTab): BotChatTab => {
      if (tab.sessionId !== session.id) return tab
      return {
        ...tab,
        title: tab.home ? tab.title : (session.title.trim() !== '' ? session.title : tab.title),
        session,
      }
    }
    tabsRef.current = tabsRef.current.map(update)
    setTabs((current) => current.map(update))
    onSessionUpdated(host.id, bot.id, session)
  }

  const handleSnapshot = useCallback((session: Session): void => {
    const current = tabsRef.current.find((tab) => tab.sessionId === session.id)
    if (current !== undefined && sessionSignature(current.session) === sessionSignature(session)) {
      return
    }
    const update = (tab: BotChatTab): BotChatTab => {
      if (tab.sessionId !== session.id) return tab
      return {
        ...tab,
        title: tab.home ? tab.title : (session.title.trim() !== '' ? session.title : tab.title),
        session,
      }
    }
    tabsRef.current = tabsRef.current.map(update)
    setTabs((current) => current.map(update))
    onSessionUpdated(host.id, bot.id, session)
  }, [bot.id, host.id, onSessionUpdated])

  async function runLifecycle(action: 'stop' | 'resume', tab: BotChatTab): Promise<void> {
    if (pending !== null) return
    setPending({ sessionId: tab.sessionId, action })
    setFeedback(null)
    try {
      const result = await runSessionLifecycle(action, host.id, tab.sessionId)
      applySession(result.session)
      if (result.warnings !== null && result.warnings.length > 0) {
        setFeedback({ tone: 'info', message: result.warnings.join(' · ') })
      }
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeSessionActionError(action, tabTitle(tab, t), cause, t),
      })
    } finally {
      setPending(null)
    }
  }

  function handlePaneAction(action: SessionStatusAction, tab: BotChatTab): void {
    if (action === 'stop' || action === 'resume') void runLifecycle(action, tab)
  }

  async function createChat(): Promise<void> {
    if (creating) return
    setCreating(true)
    setFeedback(null)
    try {
      const result = await createBotChat(host.id, bot.id)
      const session = result.session
      const tab: BotChatTab = {
        sessionId: session.id,
        title: session.title,
        home: false,
        session,
      }
      setTabs((current) => (
        current.some((entry) => entry.sessionId === session.id) ? current : [...current, tab]
      ))
      setActiveId(session.id)
      onSessionUpdated(host.id, bot.id, session)
      if (result.warnings !== null && result.warnings.length > 0) {
        setFeedback({ tone: 'info', message: result.warnings.join(' · ') })
      }
    } catch (cause) {
      setFeedback({
        tone: 'error',
        message: describeBotError(cause, t('The chat could not be created.'), t),
      })
    } finally {
      setCreating(false)
    }
  }

  async function openWorker(worker: BotWorker, view: 'session' | 'review' = 'session'): Promise<void> {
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

  function closeTab(tab: BotChatTab): void {
    if (tab.home) return
    const index = tabs.findIndex((entry) => entry.sessionId === tab.sessionId)
    if (index < 0) return
    const nextTabs = tabs.filter((entry) => entry.sessionId !== tab.sessionId)
    setTabs(nextTabs)
    if (activeId === tab.sessionId) {
      const neighbour = tabs[index - 1] ?? tabs[index + 1] ?? nextTabs[0]
      setActiveId(neighbour?.sessionId ?? null)
    }
  }

  function focusTab(index: number): void {
    const target = tabs[index]
    if (target === undefined) return
    setActiveId(target.sessionId)
    tabRefs.current.get(target.sessionId)?.focus()
  }

  function openTabMenu(tab: BotChatTab, anchor: MenuAnchor): void {
    if (botChatAction(tab.session) === null) return
    setTabMenu({ sessionId: tab.sessionId, anchor })
  }

  function onTabKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>,
    tab: BotChatTab,
    index: number,
  ): void {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const element = tabRefs.current.get(tab.sessionId) ?? null
      const rect = element?.getBoundingClientRect()
      openTabMenu(tab, {
        x: rect?.left ?? 0,
        y: rect?.bottom ?? 0,
        element,
      })
      return
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const delta = event.key === 'ArrowRight' ? 1 : -1
      focusTab((index + delta + tabs.length) % tabs.length)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusTab(event.key === 'Home' ? 0 : tabs.length - 1)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      setActiveId(tab.sessionId)
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && !tab.home) {
      event.preventDefault()
      closeTab(tab)
    }
  }

  const menuTab = tabMenu === null
    ? undefined
    : tabs.find((tab) => tab.sessionId === tabMenu.sessionId)
  const menuItems: MenuItem[] = []
  if (menuTab !== undefined) {
    const action = botChatAction(menuTab.session)
    const busy = pending !== null && pending.sessionId === menuTab.sessionId
    if (action === 'stop') {
      menuItems.push({
        key: 'stop',
        label: t('Stop'),
        icon: <StopIcon />,
        disabled: busy,
        onSelect: () => { void runLifecycle('stop', menuTab) },
      })
    } else if (action === 'resume') {
      menuItems.push({
        key: 'resume',
        label: t('Resume'),
        icon: <ResumeIcon />,
        disabled: busy,
        onSelect: () => { void runLifecycle('resume', menuTab) },
      })
    }
  }

  const chatTitles: Record<string, string> = {}
  for (const tab of tabs) chatTitles[tab.sessionId] = tabTitle(tab, t)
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
  }

  const emptyContent = (
    <div className="chat-empty">
      <BotAvatar
        shape={bot.avatarShape}
        color={bot.avatarColor}
        state="idle"
        seed={bot.id}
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
          <div className="flex h-10 shrink-0 items-center border-b border-line bg-panel">
            <div className="workspace-tabs-scroll relative flex min-w-0 flex-1 items-center gap-5 overflow-x-auto px-4 outline-none">
              <div
                role="tablist"
                aria-label={t('Bot chat tabs')}
                tabIndex={-1}
                className="flex items-center gap-5 outline-none"
              >
                {tabs.map((tab, index) => {
                  const active = tab.sessionId === activeId
                  const title = tabTitle(tab, t)
                  const tabWorkers = workers.filter((worker) => worker.botChatId === tab.sessionId)
                  const stateLabel = tabWorkers.some(isWaitingWorker)
                    ? t('Needs you')
                    : tabWorkers.some(isActiveWorker)
                      ? t('Working')
                      : sessionStateLabel(tab.session.state)
                  const tone = botChatTabTone(tab.session.state, tabWorkers)
                  const accessibleLabel = t('{title}, {state}', { title, state: stateLabel })
                  return (
                    <div
                      key={tab.sessionId}
                      id={`bot-workspace-tab-${tab.sessionId}`}
                      ref={(element) => {
                        if (element) tabRefs.current.set(tab.sessionId, element)
                        else tabRefs.current.delete(tab.sessionId)
                      }}
                      role="tab"
                      aria-selected={active}
                      aria-controls={`bot-workspace-panel-${tab.sessionId}`}
                      aria-label={accessibleLabel}
                      tabIndex={active ? 0 : -1}
                      title={title}
                      className={`group inline-flex h-10 shrink-0 cursor-pointer select-none items-center gap-1.5 border-b-2 px-0 text-[13px] outline-none transition-colors duration-150 ease-out focus-visible:ring-1 focus-visible:ring-accent ${
                        active
                          ? 'border-ink text-ink'
                          : 'border-transparent text-muted hover:text-ink'
                      }`}
                      onClick={() => setActiveId(tab.sessionId)}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        openTabMenu(tab, {
                          x: event.clientX,
                          y: event.clientY,
                          element: event.currentTarget,
                        })
                      }}
                      onKeyDown={(event) => onTabKeyDown(event, tab, index)}
                    >
                      <Badge status={tone} title={stateLabel} />
                      <span className="max-w-[180px] truncate">{title}</span>
                      {!tab.home ? (
                        <button
                          type="button"
                          tabIndex={active ? 0 : -1}
                          aria-label={t('Close {title}', { title })}
                          className={`-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-[opacity,background-color,color,transform] duration-150 active:scale-90 hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent motion-reduce:active:scale-100 sm:h-5 sm:w-5 ${
                            active
                              ? 'opacity-100'
                              : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus:pointer-events-auto focus:opacity-100'
                          }`}
                          onClick={(event) => {
                            event.stopPropagation()
                            closeTab(tab)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
                          }}
                        >
                          <CloseIcon className="h-2.5 w-2.5" />
                        </button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
              <button
                type="button"
                className="bot-workspace-add-tab -ml-1"
                aria-label={t('New chat')}
                title={t('New chat')}
                disabled={creating}
                aria-busy={creating || undefined}
                onClick={() => void createChat()}
              >
                <PlusIcon className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              aria-pressed={workersOpen}
              aria-label={t('Workers')}
              title={t('Workers')}
              onClick={() => setWorkersOpen((open) => !open)}
              className={`mr-3 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                workersOpen ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
              }`}
            >
              <span>{t('Workers')}</span>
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
          </div>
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
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              {tabs.map((tab) => {
              const visible = tab.sessionId === activeId
              return (
                <div
                  key={tab.sessionId}
                  id={`bot-workspace-panel-${tab.sessionId}`}
                  role="tabpanel"
                  aria-labelledby={`bot-workspace-tab-${tab.sessionId}`}
                  hidden={!visible}
                  className={visible ? 'absolute inset-0 flex min-h-0 flex-col' : 'hidden'}
                >
                  <ChatWorkerReportActionsContext.Provider value={reportActions}>
                    <ChatSessionPane
                      hostId={host.id}
                      sessionId={tab.sessionId}
                      title={tabTitle(tab, t)}
                      visible={visible}
                      isAdmin={false}
                      sessionState={tab.session.state}
                      pendingAction={pending !== null && pending.sessionId === tab.sessionId ? pending.action : null}
                      allowRestart={false}
                      allowRemove={false}
                      terminalPlaceholder="Resume chat to continue"
                      emptyContent={emptyContent}
                      preComposer={visible ? (
                        <>
                          <BotWorkerStrip
                            workers={activeWorkersForChat(workers, tab.sessionId)}
                            stoppingId={stoppingWorkerId}
                            onOpenWorker={(worker) => { void openWorker(worker) }}
                            onStopWorker={(worker) => { void stopWorker(worker) }}
                          />
                          <BotWorkerRequestStack
                            hostId={host.id}
                            botId={bot.id}
                            botName={bot.name}
                            coordinatorApprovals={bot.coordinatorApprovals === true}
                            workers={workers.filter((worker) => worker.botChatId === tab.sessionId)}
                            onWorkerUpdated={handleWorkerUpdated}
                            onRefresh={() => setWorkerRefreshNonce((value) => value + 1)}
                          />
                        </>
                      ) : undefined}
                      labels={sessionLabels}
                      translate={t}
                      onSessionSnapshot={handleSnapshot}
                      onAction={(action) => handlePaneAction(action, tab)}
                    />
                  </ChatWorkerReportActionsContext.Provider>
                </div>
              )
              })}
            </div>
          </div>
        </>
      )}
      </section>
      {phase === 'ready' && workersOpen ? (
        <BotWorkersDock
          botName={bot.name}
          workers={workers}
          error={workersError}
          stoppingId={stoppingWorkerId}
          activeChatId={activeId}
          chatTitles={chatTitles}
          onClose={() => setWorkersOpen(false)}
          onOpenWorker={(worker) => { void openWorker(worker) }}
          onStopWorker={(worker) => { void stopWorker(worker) }}
          onRetry={() => setWorkerRefreshNonce((value) => value + 1)}
        />
      ) : null}
      <Menu
        open={tabMenu !== null && menuTab !== undefined && menuItems.length > 0}
        anchor={tabMenu?.anchor ?? null}
        items={menuItems}
        onClose={() => setTabMenu(null)}
        ariaLabel={t('Chat actions')}
      />
    </section>
  )
}
