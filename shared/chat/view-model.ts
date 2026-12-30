import type {
  ChatBackgroundTask,
  ChatQueueItem,
  ChatQueuePause,
  ChatRequest,
  ChatSubagent,
  ChatTurn,
} from '@shared/client/types/chat'
import type { Harness } from '@shared/client/types/harness'
import type { ActivitySummary, Session } from '@shared/client/types/session'

import { projectChat, type ChatProjection } from './projection'
import { collectChatWork, isTaskActive, stopTaskKey } from './subagents'
import type { ChatItemView, ChatTranscriptState } from './types'

export type ChatActivityState = 'working' | 'waiting' | 'idle' | 'stopped' | 'failed' | 'starting' | 'unknown'

export interface ChatActivityView {
  state: ChatActivityState
  /** English source key; render through the app translator. */
  labelKey: string
  noteKey: string | null
  noteVars?: Record<string, string | number>
  monitoring: boolean
  attentionKind: 'permission' | 'question' | null
  outcome: 'completed' | 'failed' | null
  source: 'session' | 'chat'
}

export type ChatTurnConceptState = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

export interface ChatTurnSummary {
  turnId: string
  state: ChatTurnConceptState
  prompt: string
  startedAt: string
  endedAt: string | null
  durationMs: number | null
}

export interface ChatContextUsageView {
  usedTokens: number
  windowTokens: number
  percent: number
}

export interface ChatTaskDockView {
  all: ChatBackgroundTask[]
  active: ChatBackgroundTask[]
  done: ChatBackgroundTask[]
  supportsStop: boolean
}

export interface ChatQueueView {
  items: ChatQueueItem[]
  count: number
  busy: boolean
  canSteer: boolean
  canSendNow: boolean
  pause: ChatQueuePause | null
}

export interface ChatRequestsView {
  pending: ChatRequest[]
  latestResolved: ChatRequest | null
}

export interface ChatSessionViewModel {
  session: {
    id: string | null
    title: string
    state: Session['state'] | null
    activity: ChatActivityView
  }
  transcript: ChatProjection
  turns: {
    active: ChatTurnSummary | null
    all: ChatTurnSummary[]
  }
  work: {
    tasks: ChatBackgroundTask[]
    subagents: ChatSubagent[]
    dockTasks: ChatBackgroundTask[]
    dock: ChatTaskDockView
  }
  queue: ChatQueueView
  requests: ChatRequestsView
  context: {
    usage: ChatContextUsageView | null
  }
  composer: {
    busy: boolean
    needsYou: boolean
    terminal: boolean
  }
}

export interface BuildChatViewModelInput {
  state: ChatTranscriptState
  session: Session | null
  harness: Harness | null
  /** Absolute workspace root used to shorten file paths in the transcript. */
  workspaceRoot?: string
  /** Tests and deterministic screenshots can pin the clock. */
  now?: number
}

const ACTIVE_TURN_STATES = new Set(['pending', 'streaming', 'waiting_input'])
const LIVE_ACTIVITY_STATES = new Set(['working', 'waiting', 'idle', 'unknown'])

export function activeChatTurn(turns: readonly ChatTurn[]): ChatTurn | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (turn !== undefined && ACTIVE_TURN_STATES.has(turn.state)) return turn
  }
  return null
}

export function turnConceptState(state: string): ChatTurnConceptState {
  if (state === 'pending' || state === 'streaming') return 'running'
  if (state === 'waiting_input') return 'waiting'
  if (state === 'failed') return 'failed'
  if (state === 'cancelled') return 'cancelled'
  return 'completed'
}

function turnDuration(turn: ChatTurn): number | null {
  const started = Date.parse(turn.startedAt)
  const ended = turn.endedAt === null || turn.endedAt === undefined ? Number.NaN : Date.parse(turn.endedAt)
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return null
  return ended - started
}

export function summarizeTurns(turns: readonly ChatTurn[]): ChatTurnSummary[] {
  return turns
    .slice()
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .map((turn) => ({
      turnId: turn.turnId,
      state: turnConceptState(turn.state),
      prompt: turn.prompt,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt ?? null,
      durationMs: turnDuration(turn),
    }))
}

export function latestResolvedRequest(requests: readonly ChatRequest[]): ChatRequest | null {
  let latest: ChatRequest | null = null
  let latestAt = -Infinity
  for (const request of requests) {
    if (request.state === 'pending') continue
    const stamp = Date.parse(request.resolvedAt ?? request.createdAt)
    if (!Number.isFinite(stamp)) continue
    if (stamp >= latestAt) {
      latestAt = stamp
      latest = request
    }
  }
  return latest
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function parseUsageValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function positiveNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  }
  return undefined
}

function nonNegativeNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  }
  return undefined
}

/**
 * Normalize the real provider usage payload stored on a turn.
 *
 * Codex app-server reports `{ last: { totalTokens }, modelContextWindow }` on
 * `thread/tokenUsage/updated`. Other adapters report token accounting without a
 * context window, so they intentionally yield null instead of an invented ring.
 */
export function contextUsageFromTurns(turns: readonly ChatTurn[]): ChatContextUsageView | null {
  const ordered = turns.slice().sort((left, right) => left.startedAt.localeCompare(right.startedAt))
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const turn = ordered[index]
    if (turn === undefined) continue
    const raw = recordOf(parseUsageValue(turn.usage))
    if (raw === null) continue
    const last = recordOf(raw.last)
    const usedTokens = nonNegativeNumber(
      last?.totalTokens,
      last?.total_tokens,
      raw.totalTokens,
      raw.total_tokens,
    )
    const windowTokens = positiveNumber(
      raw.modelContextWindow,
      raw.model_context_window,
      raw.contextWindow,
      raw.context_window,
    )
    if (usedTokens === undefined || windowTokens === undefined) continue
    const percent = Math.max(0, Math.min(100, (usedTokens / windowTokens) * 100))
    return { usedTokens, windowTokens, percent }
  }
  return null
}

function isDockTaskCandidate(item: ChatItemView): boolean {
  return item.kind === 'background_task.updated'
}

/**
 * The dock roster is the active task run plus the tasks that settled inside
 * that same run. A new active task after everything settled starts a new run
 * and retires the previous run's settled rows from the dock; the transcript
 * keeps every historical task item.
 */
export function selectCurrentTaskRun(
  items: readonly ChatItemView[],
  excludedAgentIds: ReadonlySet<string> = new Set(),
): ChatBackgroundTask[] {
  const ordered = items
    .filter(isDockTaskCandidate)
    .slice()
    .sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id))
  const latest = new Map<string, ChatBackgroundTask>()
  for (const item of ordered) {
    const task = item.payload as ChatBackgroundTask | null
    if (task === null || typeof task !== 'object' || typeof task.id !== 'string' || task.id === '') continue
    if (task.ambient === true || task.skipTranscript === true) continue
    if (task.kind === 'agent' && task.agentId !== undefined && excludedAgentIds.has(task.agentId)) continue
    latest.set(stopTaskKey(task), task)
  }
  const tasks = [...latest.values()]
  if (tasks.length === 0) return []

  const hasTimeline = tasks.every((task) => (
    typeof task.startedAt === 'number'
    && Number.isFinite(task.startedAt)
    && (isTaskActive(task) || (typeof task.settledAt === 'number' && Number.isFinite(task.settledAt)))
  ))
  if (hasTimeline) {
    // A run is a set of tasks whose lifetimes overlap (or run concurrently).
    // A task that starts after every task of the previous run has settled
    // begins a fresh run; the older run's settled rows leave the dock.
    const order = new Map(tasks.map((task, index) => [stopTaskKey(task), index]))
    const sorted = tasks.slice().sort((left, right) => (
      (left.startedAt ?? 0) - (right.startedAt ?? 0)
      || (order.get(stopTaskKey(left)) ?? 0) - (order.get(stopTaskKey(right)) ?? 0)
    ))
    const runs: Array<{ keys: Set<string>; end: number; active: boolean }> = []
    for (const task of sorted) {
      const active = isTaskActive(task)
      const start = task.startedAt ?? 0
      const end = active ? Number.POSITIVE_INFINITY : (task.settledAt ?? start)
      const key = stopTaskKey(task)
      const current = runs[runs.length - 1]
      if (current === undefined || start > current.end) {
        runs.push({ keys: new Set([key]), end, active })
      } else {
        current.keys.add(key)
        current.end = Math.max(current.end, end)
        current.active = current.active || active
      }
    }
    const activeRuns = runs.filter((run) => run.active)
    const chosen = activeRuns[activeRuns.length - 1] ?? runs[runs.length - 1]
    if (chosen === undefined) return tasks
    return tasks.filter((task) => chosen.keys.has(stopTaskKey(task)))
  }

  // Payloads without timing data fall back to durable item ordering.
  const roster = new Map<string, ChatBackgroundTask>()
  let hasActive = false
  for (const item of ordered) {
    const task = item.payload as ChatBackgroundTask | null
    if (task === null || typeof task !== 'object' || typeof task.id !== 'string' || task.id === '') continue
    if (task.ambient === true || task.skipTranscript === true) continue
    if (task.kind === 'agent' && task.agentId !== undefined && excludedAgentIds.has(task.agentId)) continue
    const key = stopTaskKey(task)
    const active = isTaskActive(task)
    if (active) {
      if (!hasActive && roster.size > 0) roster.clear()
      hasActive = true
      roster.set(key, task)
      continue
    }
    roster.set(key, task)
    hasActive = [...roster.values()].some(isTaskActive)
  }
  return [...roster.values()]
}

function activityStateFromHost(activity: ActivitySummary | undefined): ChatActivityState | null {
  if (activity === undefined) return null
  switch (activity.state) {
    case 'working': return 'working'
    case 'waiting': return 'waiting'
    case 'idle': return 'idle'
    default: return LIVE_ACTIVITY_STATES.has(activity.state) ? 'unknown' : null
  }
}

function labelForLiveState(
  state: ChatActivityState,
  attentionKind: 'permission' | 'question' | null,
): string {
  switch (state) {
    case 'waiting':
      return attentionKind === 'question' ? 'Waiting for an answer' : 'Waiting for approval'
    case 'working': return 'Working'
    case 'idle': return 'Idle'
    case 'stopped': return 'Stopped'
    case 'failed': return 'Failed'
    case 'starting': return 'Starting…'
    default: return 'Unknown'
  }
}

function deriveActivity(
  session: Session | null,
  state: ChatTranscriptState,
  turns: ChatTurnSummary[],
  activeTurn: ChatTurnSummary | null,
  activeTasks: number,
  doneDockTasks: number,
): ChatActivityView {
  const host = session?.activity
  const hostState = activityStateFromHost(host)
  const pendingRequests = state.requests.filter((request) => request.state === 'pending')
  const pendingRequest = pendingRequests[0]
  const latestTurn = turns.at(-1) ?? null
  const hostOutcome = host?.outcome ?? null
  const turnOutcome: 'completed' | 'failed' | null = latestTurn?.state === 'failed'
    ? 'failed'
    : latestTurn?.state === 'completed'
      ? 'completed'
      : null
  const outcome = hostOutcome ?? turnOutcome

  let activityState: ChatActivityState = 'unknown'
  let attentionKind: 'permission' | 'question' | null = null
  let source: 'session' | 'chat' = 'chat'

  if (session !== null && session.state !== 'live' && session.state !== 'starting') {
    activityState = session.state === 'failed' ? 'failed' : 'stopped'
  } else if (session?.state === 'starting') {
    activityState = 'starting'
  } else if (pendingRequest !== undefined) {
    attentionKind = pendingRequest.kind === 'question' ? 'question' : 'permission'
    activityState = 'waiting'
  } else if (activeTurn?.state === 'waiting') {
    attentionKind = host?.attentionKind ?? null
    activityState = 'waiting'
    if (hostState === 'waiting') source = 'session'
  } else if (activeTurn?.state === 'running') {
    activityState = 'working'
  } else if (activeTasks > 0) {
    activityState = 'working'
  } else if (hostState === 'waiting') {
    attentionKind = host?.attentionKind ?? null
    activityState = 'waiting'
    source = 'session'
  } else if (hostState === 'working' && host?.workingMode === 'monitoring') {
    activityState = 'working'
    source = 'session'
  } else if (session !== null && session.state === 'live') {
    // The host snapshot can lag behind turn terminal/cancel events. A live
    // session with no active turn/request/task is Idle immediately, otherwise
    // the Session pill stays Working until the next snapshot poll.
    activityState = 'idle'
    if (hostState === 'idle') source = 'session'
  } else if (hostState === 'working') {
    activityState = 'working'
    source = 'session'
  } else if (hostState === 'idle') {
    activityState = 'idle'
    source = 'session'
  } else if (hostState === 'unknown') {
    activityState = 'unknown'
    source = 'session'
  }

  if (attentionKind === null && activityState === 'waiting') {
    attentionKind = host?.attentionKind ?? (pendingRequest?.kind === 'question' ? 'question' : 'permission')
  }
  if (activityState !== 'waiting') attentionKind = activityState === 'working' && host?.attentionKind !== null
    ? null
    : attentionKind

  let noteKey: string | null = null
  let noteVars: Record<string, string | number> | undefined
  if (activeTasks > 0) {
    noteKey = activeTasks === 1 ? '1 background task monitoring' : '{count} background tasks monitoring'
    if (activeTasks > 1) noteVars = { count: activeTasks }
  } else if (host?.workingMode === 'monitoring') {
    noteKey = 'Monitoring background tasks'
  } else if (activityState === 'idle') {
    if (outcome === 'failed') {
      noteKey = 'Finished with errors'
    } else if (doneDockTasks > 0) {
      noteKey = doneDockTasks === 1
        ? 'last turn completed · 1 background task finished'
        : 'last turn completed · {count} background tasks finished'
      if (doneDockTasks > 1) noteVars = { count: doneDockTasks }
    } else if (outcome === 'completed') {
      noteKey = 'last turn completed'
    }
  }

  const monitoring = activeTasks > 0 || host?.workingMode === 'monitoring'

  return {
    state: activityState,
    labelKey: labelForLiveState(activityState, attentionKind),
    noteKey,
    ...(noteVars === undefined ? {} : { noteVars }),
    monitoring,
    attentionKind,
    outcome,
    source,
  }
}

export function buildChatViewModel({
  state,
  session,
  harness,
  workspaceRoot,
}: BuildChatViewModelInput): ChatSessionViewModel {
  const transcript = projectChat(state, workspaceRoot === undefined ? {} : { workspaceRoot })
  const turns = summarizeTurns(state.turns)
  const activeTurn = activeChatTurn(state.turns)
  const activeTurnSummary = activeTurn === null
    ? null
    : turns.find((turn) => turn.turnId === activeTurn.turnId) ?? null
  const work = collectChatWork(state.items)
  const subagentIds = new Set(work.subagents.map((agent) => agent.id))
  const dockTasks = selectCurrentTaskRun(state.items, subagentIds)
  const activeDock = dockTasks.filter(isTaskActive)
  const doneDock = dockTasks.filter((task) => !isTaskActive(task))
  const activeTasks = work.tasks.filter(isTaskActive).length
  const pendingRequests = state.requests.filter((request) => request.state === 'pending')
  const busy = activeTurn !== null
  const needsYou = pendingRequests.length > 0
  const terminal = session !== null
    && (session.state === 'failed' || session.state === 'unavailable' || session.state === 'exited')
  const activity = deriveActivity(
    session,
    state,
    turns,
    activeTurnSummary,
    activeTasks,
    doneDock.length,
  )

  return {
    session: {
      id: session?.id ?? null,
      title: session?.title ?? '',
      state: session?.state ?? null,
      activity,
    },
    transcript,
    turns: {
      active: activeTurnSummary,
      all: turns,
    },
    work: {
      tasks: work.tasks,
      subagents: work.subagents,
      dockTasks,
      dock: {
        all: dockTasks,
        active: activeDock,
        done: doneDock,
        supportsStop: state.supportsTaskStop,
      },
    },
    queue: {
      items: state.queue,
      count: state.queue.length,
      busy,
      canSteer: busy && harness?.capabilities.chatSteer === true,
      canSendNow: !busy && state.queue.length > 0,
      pause: state.queuePause,
    },
    requests: {
      pending: pendingRequests,
      latestResolved: latestResolvedRequest(state.requests),
    },
    context: {
      usage: contextUsageFromTurns(state.turns),
    },
    composer: {
      busy,
      needsYou,
      terminal,
    },
  }
}
