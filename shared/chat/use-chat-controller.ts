import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { listHarnesses } from '@shared/client/api/harnesses'
import type { ChatBackgroundTask, ChatSubagent } from '@shared/client/types/chat'
import type { Harness } from '@shared/client/types/harness'
import type { Session, SessionState } from '@shared/client/types/session'
import { useSessionSnapshot } from '@shared/session/use-session-snapshot'

import { useChatSession } from './use-chat-session'
import { activeChatTurn, buildChatViewModel } from './view-model'
import { isTaskActive, normalizeSubagentState, stopTaskKey } from './subagents'
import { useChatTaskStop, type ChatTaskStopController } from '@shared/session/chat/use-chat-task-stop'
import { useChatSessionReconcile } from '@shared/session/chat/use-chat-session-reconcile'

export interface UseChatControllerOptions {
  hostId: string
  sessionId: string
  visible: boolean
  /** Lifecycle state known by the open workspace tab (updated immediately by session actions). */
  sessionState?: SessionState
  /** Absolute workspace root used to shorten file paths in the transcript. */
  workspaceRoot?: string
  onSessionSnapshot?: (session: Session) => void
}

export interface ChatController {
  store: ReturnType<typeof useChatSession>['store']
  state: ReturnType<typeof useChatSession>['state']
  session: Session | null
  snapshotSession: Session | null
  harness: Harness | null
  viewModel: ReturnType<typeof buildChatViewModel>
  activeTurn: ReturnType<typeof activeChatTurn>
  busy: boolean
  needsYou: boolean
  terminal: boolean
  refreshSnapshot: () => void
  taskStop: ChatTaskStopController
  stopTask: (taskId: string) => void
  stopAllTasks: () => void
  stopActive: () => void
  openAgentId: string | null
  openAgentRecord: ChatSubagent | undefined
  openAgentChain: ChatSubagent[]
  openAgentTask: ChatBackgroundTask | undefined
  openAgentCanStop: boolean
  openAgentStopping: boolean
  openSubagent: (agentId: string) => void
  closeSubagent: () => void
  goBackFromSubagent: () => void
  loadSubagentHistory: (agentId: string, before?: number) => Promise<number>
  retryOpenSubagent: () => void
  stopOpenSubagent: () => void
  respondPermission: (requestId: string, decision: 'allow' | 'always' | 'deny') => Promise<void>
  respondQuestion: (requestId: string, answers: string[]) => Promise<void>
  updateQueued: (queueId: string, text: string) => Promise<void>
  deleteQueued: (queueId: string) => Promise<void>
  steerQueued: (queueId: string) => Promise<void>
  sendQueued: (queueId: string) => Promise<void>
  resumeQueue: () => void
}

export function useChatController({
  hostId,
  sessionId,
  visible,
  sessionState,
  workspaceRoot,
  onSessionSnapshot,
}: UseChatControllerOptions): ChatController {
  const { store, state } = useChatSession(hostId, sessionId)
  const [snapshotNonce, setSnapshotNonce] = useState(0)
  const snapshot = useSessionSnapshot(hostId, sessionId, {
    enabled: true,
    refreshKey: snapshotNonce,
  })
  const snapshotSession = snapshot.session
  const reloadSnapshot = snapshot.reload
  const snapshotStateRef = useRef(snapshotSession?.state)
  snapshotStateRef.current = snapshotSession?.state
  const previousTabState = useRef(sessionState)
  useEffect(() => {
    const previous = previousTabState.current
    previousTabState.current = sessionState
    if (sessionState === undefined || previous === sessionState) return
    if (snapshotStateRef.current === sessionState) return
    // A sidebar/tab lifecycle action updated the workspace tab before this
    // pane's snapshot poll noticed; fetch the new session snapshot at once.
    reloadSnapshot()
  }, [reloadSnapshot, sessionState])
  const session = useMemo(() => (
    snapshotSession !== null
    && sessionState !== undefined
    && (sessionState === 'live' || sessionState === 'starting')
    && (snapshotSession.state === 'failed'
      || snapshotSession.state === 'unavailable'
      || snapshotSession.state === 'exited')
      ? { ...snapshotSession, state: sessionState }
      : snapshotSession
  ), [sessionState, snapshotSession])
  const onSessionSnapshotRef = useRef(onSessionSnapshot)
  onSessionSnapshotRef.current = onSessionSnapshot
  const [harness, setHarness] = useState<Harness | null>(null)
  const refreshSnapshot = useCallback(() => {
    setSnapshotNonce((value) => value + 1)
  }, [])
  const reloadTranscript = useCallback(() => { void store.reload() }, [store])
  useChatSessionReconcile(session?.state, visible, reloadTranscript)
  const viewModel = useMemo(
    () => buildChatViewModel({
      state,
      session,
      harness,
      ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
    }),
    [harness, session, state, workspaceRoot],
  )
  const activeTurn = useMemo(() => activeChatTurn(state.turns), [state.turns])
  const lastActiveTurnRef = useRef<{ sessionId: string; turnId: string | null }>({
    sessionId,
    turnId: null,
  })
  useEffect(() => {
    const current = activeTurn?.turnId ?? null
    const previous = lastActiveTurnRef.current
    lastActiveTurnRef.current = { sessionId, turnId: current }
    if (previous.sessionId === sessionId && previous.turnId !== null && current === null) {
      // The host Session snapshot carries sidebar/activity data and is polled
      // every 5s. Refresh it as soon as the active turn settles (complete,
      // cancel or failure) instead of waiting for the next poll.
      reloadSnapshot()
    }
  }, [activeTurn, reloadSnapshot, sessionId])
  const activeTaskCount = viewModel.work.tasks.filter(isTaskActive).length
  const lastActiveTaskCountRef = useRef<{ sessionId: string; count: number }>({
    sessionId,
    count: 0,
  })
  useEffect(() => {
    const previous = lastActiveTaskCountRef.current
    lastActiveTaskCountRef.current = { sessionId, count: activeTaskCount }
    if (previous.sessionId === sessionId && previous.count > 0 && activeTaskCount === 0) {
      reloadSnapshot()
    }
  }, [activeTaskCount, reloadSnapshot, sessionId])
  const { busy, needsYou, terminal } = viewModel.composer
  const stopRequest = useCallback((taskId?: string) => store.stopBackgroundTask(taskId), [store])
  const taskStop = useChatTaskStop(viewModel.work.tasks, state.supportsTaskStop, stopRequest)
  const sessionKey = `${hostId}:${sessionId}`
  const [openAgent, setOpenAgent] = useState<{ sessionKey: string; agentId: string } | null>(null)
  const openAgentId = openAgent !== null && openAgent.sessionKey === sessionKey ? openAgent.agentId : null
  const openSubagent = useCallback((agentId: string) => {
    if (agentId === '') return
    setOpenAgent({ sessionKey, agentId })
  }, [sessionKey])
  const closeSubagent = useCallback(() => setOpenAgent(null), [])
  const agentById = useMemo(
    () => new Map(viewModel.work.subagents.map((agent) => [agent.id, agent] as const)),
    [viewModel.work.subagents],
  )
  const openAgentRecord = openAgentId === null ? undefined : agentById.get(openAgentId)
  const openAgentChain = useMemo<ChatSubagent[]>(() => {
    if (openAgentRecord === undefined) return []
    const chain: ChatSubagent[] = []
    const seen = new Set<string>()
    let cursor: ChatSubagent | undefined = openAgentRecord
    while (cursor !== undefined && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      chain.unshift(cursor)
      const parentId: string | undefined = cursor.parentId
      cursor = parentId !== undefined && parentId !== '' ? agentById.get(parentId) : undefined
    }
    return chain
  }, [agentById, openAgentRecord])
  const openAgentTask = useMemo(() => {
    if (openAgentRecord === undefined) return undefined
    if (openAgentRecord.taskId !== undefined) {
      const match = viewModel.work.tasks.find(
        (task) => task.taskId === openAgentRecord.taskId || task.id === openAgentRecord.taskId,
      )
      if (match !== undefined) return match
    }
    return viewModel.work.tasks.find((task) => task.agentId === openAgentRecord.id)
  }, [openAgentRecord, viewModel.work.tasks])
  const openAgentStopId = openAgentTask !== undefined
    ? stopTaskKey(openAgentTask)
    : openAgentRecord?.taskId
  const openAgentCanStop = state.supportsTaskStop
    && openAgentRecord !== undefined
    && normalizeSubagentState(openAgentRecord.state) === 'working'
    && openAgentStopId !== undefined
    && openAgentStopId !== ''
  const openAgentStopping = openAgentStopId !== undefined && taskStop.stoppingKeys.has(openAgentStopId)
  const goBackFromSubagent = useCallback(() => {
    if (openAgentId === null) return
    const parentId = openAgentRecord?.parentId
    if (parentId !== undefined && parentId !== '' && agentById.has(parentId)) {
      openSubagent(parentId)
    } else {
      closeSubagent()
    }
  }, [agentById, closeSubagent, openAgentId, openAgentRecord, openSubagent])
  const loadSubagentHistory = useCallback(
    (agentId: string, before?: number) => store.loadSubagentHistory(
      agentId,
      before === undefined ? {} : { before },
    ),
    [store],
  )
  const retryOpenSubagent = useCallback(() => {
    if (openAgentId !== null) void store.loadSubagentHistory(openAgentId)
  }, [openAgentId, store])
  const stopOpenSubagent = useCallback(() => {
    if (openAgentStopId !== undefined && openAgentStopId !== '') {
      void taskStop.stopTask(openAgentStopId)
    }
  }, [openAgentStopId, taskStop.stopTask])
  const stopTask = useCallback((taskId: string) => {
    void taskStop.stopTask(taskId)
  }, [taskStop.stopTask])
  const stopAllTasks = useCallback(() => {
    void taskStop.stopAll()
  }, [taskStop.stopAll])
  const stopActive = useCallback(() => {
    void store.cancelActive().catch(() => undefined)
  }, [store])

  useEffect(() => {
    if (snapshotSession === null) return
    onSessionSnapshotRef.current?.(snapshotSession)
  }, [snapshotSession])

  useEffect(() => {
    let cancelled = false
    listHarnesses(hostId)
      .then((result) => {
        if (cancelled) return
        setHarness(result.harnesses.find((entry) => entry.id === session?.harness) ?? null)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [hostId, session?.harness])

  useEffect(() => {
    if (!visible) return
    const timer = window.setInterval(() => setSnapshotNonce((value) => value + 1), 5000)
    return () => window.clearInterval(timer)
  }, [visible])

  useEffect(() => {
    if (openAgentId === null) return
    const transcript = state.subagentTranscripts[openAgentId]
    if (
      transcript === undefined
      || (!transcript.loaded && !transcript.loading && transcript.error === null)
    ) {
      void store.loadSubagentHistory(openAgentId)
    }
  }, [openAgentId, state.subagentTranscripts, store])

  return {
    store,
    state,
    session,
    snapshotSession,
    harness,
    viewModel,
    activeTurn,
    busy,
    needsYou,
    terminal,
    refreshSnapshot,
    taskStop,
    stopTask,
    stopAllTasks,
    stopActive,
    openAgentId,
    openAgentRecord,
    openAgentChain,
    openAgentTask,
    openAgentCanStop,
    openAgentStopping,
    openSubagent,
    closeSubagent,
    goBackFromSubagent,
    loadSubagentHistory,
    retryOpenSubagent,
    stopOpenSubagent,
    respondPermission: (requestId, decision) => store.respondPermission(requestId, decision),
    respondQuestion: (requestId, answers) => store.respondQuestion(requestId, answers),
    updateQueued: (queueId, text) => store.updateQueued(queueId, text),
    deleteQueued: (queueId) => store.deleteQueued(queueId),
    steerQueued: (queueId) => store.steerQueued(queueId),
    sendQueued: (queueId) => store.sendQueued(queueId),
    resumeQueue: () => { void store.resumeQueue() },
  }
}
