import type {
  ChatBackgroundTask,
  ChatSubagent,
  ChatSubagentState,
} from '@shared/client/types/chat'

const TERMINAL_STATES: ReadonlySet<string> = new Set([
  'idle',
  'completed',
  'failed',
  'stopped',
  'unverifiable',
])

const SETTLED_PRECEDENCE = ['failed', 'stopped', 'unverifiable', 'idle', 'completed'] as const
const ADVERSE_PRECEDENCE = ['failed', 'stopped', 'unverifiable'] as const

export function normalizeSubagentState(state: string): ChatSubagentState {
  if (state === 'working') return 'working'
  return TERMINAL_STATES.has(state) ? state as ChatSubagentState : 'unverifiable'
}

export function isSubagentTerminal(state: string): boolean {
  return normalizeSubagentState(state) !== 'working'
}

export function isTaskActive(task: ChatBackgroundTask): boolean {
  return task.state === 'working' || task.state === 'monitoring' || task.state === 'waiting'
}

export function isTaskAmbient(task: ChatBackgroundTask): boolean {
  return task.ambient === true
}

/** Give duplicate subagent labels an ordinal suffix like Orca ("Audit", "Audit 2"). */
export function disambiguateSubagentLabels(agents: readonly ChatSubagent[]): ChatSubagent[] {
  const taken = new Set<string>()
  const repeated = new Set<string>()
  for (const agent of agents) {
    if (taken.has(agent.label)) repeated.add(agent.label)
    taken.add(agent.label)
  }
  const claimed = new Set<string>()
  const nextOrdinal = new Map<string, number>()
  return agents.map((agent) => {
    let label = agent.label
    if (repeated.has(label) && claimed.has(label)) {
      let ordinal = nextOrdinal.get(agent.label) ?? 2
      for (; taken.has(label) || claimed.has(label); ordinal += 1) {
        label = `${agent.label} ${String(ordinal)}`
      }
      nextOrdinal.set(agent.label, ordinal)
    }
    claimed.add(label)
    return label === agent.label ? agent : { ...agent, label }
  })
}

export interface SubagentGroupSummary {
  total: number
  working: number
  settledState: ChatSubagentState | null
  settledCount: number
  adverseState: ChatSubagentState | null
  adverseCount: number
  tokens: number | null
  clockStartedAt: number | null
  settledAt: number | null
}

function subagentClockStart(
  agents: readonly ChatSubagent[],
  settledAt: number | null,
): number | null {
  const runs: [number, number][] = []
  let liveFrom: number | null = null
  for (const agent of agents) {
    if (typeof agent.startedAt !== 'number') continue
    if (normalizeSubagentState(agent.state) === 'working') {
      liveFrom = liveFrom === null ? agent.startedAt : Math.min(liveFrom, agent.startedAt)
    } else if (typeof agent.settledAt === 'number') {
      runs.push([agent.startedAt, Math.max(agent.startedAt, agent.settledAt)])
    }
  }
  const cutoff = liveFrom ?? Infinity
  let covered = 0
  let reach = -Infinity
  for (const [start, end] of runs.sort((a, b) => a[0] - b[0])) {
    covered += Math.max(0, Math.min(end, cutoff) - Math.max(start, reach))
    reach = Math.max(reach, end)
  }
  if (liveFrom !== null) return liveFrom - covered
  return settledAt === null || runs.length === 0 ? null : settledAt - covered
}

export function summarizeSubagentGroup(agents: readonly ChatSubagent[]): SubagentGroupSummary {
  const counts = new Map<ChatSubagentState, number>()
  let working = 0
  let tokens: number | null = null
  let settledAt: number | null = null
  for (const agent of agents) {
    const state = normalizeSubagentState(agent.state)
    if (state === 'working') {
      working += 1
    } else {
      counts.set(state, (counts.get(state) ?? 0) + 1)
    }
    if (typeof agent.totalTokens === 'number' && Number.isFinite(agent.totalTokens)) {
      tokens = (tokens ?? 0) + agent.totalTokens
    }
    if (typeof agent.settledAt === 'number') {
      settledAt = settledAt === null ? agent.settledAt : Math.max(settledAt, agent.settledAt)
    }
  }
  const settledState = working > 0
    ? null
    : (SETTLED_PRECEDENCE.find((state) => counts.has(state)) ?? null)
  const adverseState = ADVERSE_PRECEDENCE.find((state) => counts.has(state)) ?? null
  return {
    total: agents.length,
    working,
    settledState,
    settledCount: settledState === null ? 0 : (counts.get(settledState) ?? 0),
    adverseState,
    adverseCount: adverseState === null ? 0 : (counts.get(adverseState) ?? 0),
    tokens,
    clockStartedAt: subagentClockStart(agents, working > 0 ? null : settledAt),
    settledAt: working > 0 ? null : settledAt,
  }
}

export function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(Math.round(tokens))
  const scaled = tokens < 1_000_000 ? tokens / 1_000 : tokens / 1_000_000
  const suffix = tokens < 1_000_000 ? 'k' : 'M'
  return `${scaled.toFixed(1).replace(/\.0$/u, '')}${suffix}`
}

export function subagentRoleLabel(agentType: string | undefined): string | null {
  const words = agentType?.replace(/[-_]+/gu, ' ').trim()
  if (!words || words === 'default') return null
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatBackgroundTaskStatus(task: ChatBackgroundTask, translate?: (key: string, vars?: Record<string, string | number>) => string): string {
  const tr = translate ?? ((key: string) => key)
  const parts: string[] = [tr(backgroundTaskStateKey(task.state))]
  if (task.error && task.state === 'blocked') parts.push(task.error)
  if (typeof task.totalTokens === 'number') {
    parts.push(tr('{count} tokens', { count: formatCompactTokens(task.totalTokens) }))
  }
  return parts.join(' · ')
}

export function stopTaskKey(task: ChatBackgroundTask): string {
  return task.taskId ?? task.id
}

export function backgroundTaskStateKey(state: ChatBackgroundTask['state']): string {
  switch (state) {
    case 'working': return 'Working'
    case 'monitoring': return 'Monitoring'
    case 'waiting': return 'Waiting'
    case 'blocked': return 'Failed'
    case 'done': return 'Done'
    case 'idle': return 'Stopped'
    case 'unverifiable': return 'Status unavailable'
  }
}

export function subagentStateKey(state: ChatSubagentState): string {
  switch (state) {
    case 'working': return 'Working'
    case 'completed': return 'Completed'
    case 'failed': return 'Failed'
    case 'stopped': return 'Stopped'
    case 'idle': return 'Idle'
    case 'unverifiable': return 'Status unavailable'
  }
}

export function backgroundTaskElapsedMs(task: ChatBackgroundTask, now: number): number | null {
  if (typeof task.startedAt !== 'number' || !Number.isFinite(task.startedAt)) {
    return typeof task.durationMs === 'number' && Number.isFinite(task.durationMs)
      ? Math.max(0, task.durationMs)
      : null
  }
  if (isTaskActive(task)) return Math.max(0, now - task.startedAt)
  if (typeof task.settledAt === 'number' && Number.isFinite(task.settledAt)) {
    return Math.max(0, task.settledAt - task.startedAt)
  }
  if (typeof task.durationMs === 'number' && Number.isFinite(task.durationMs)) {
    return Math.max(0, task.durationMs)
  }
  return null
}

export function subagentElapsedMs(agent: ChatSubagent, now: number): number | null {
  if (typeof agent.startedAt !== 'number' || !Number.isFinite(agent.startedAt)) return null
  if (normalizeSubagentState(agent.state) === 'working') {
    return Math.max(0, now - agent.startedAt)
  }
  if (typeof agent.settledAt === 'number' && Number.isFinite(agent.settledAt)) {
    return Math.max(0, agent.settledAt - agent.startedAt)
  }
  return null
}

export function groupElapsedMs(summary: SubagentGroupSummary, now: number): number | null {
  if (summary.clockStartedAt === null) return null
  const end = summary.settledAt ?? (summary.working > 0 ? now : null)
  if (end === null) return null
  return Math.max(0, end - summary.clockStartedAt)
}

export interface ChatWorkCollections {
  tasks: ChatBackgroundTask[]
  subagents: ChatSubagent[]
}

/** Latest background-task and subagent snapshots in durable item order. */
export function collectChatWork(items: readonly { kind: string; payload: any }[]): ChatWorkCollections {
  const tasks = new Map<string, ChatBackgroundTask>()
  const subagents = new Map<string, ChatSubagent>()
  for (const item of items) {
    if (item.kind === 'background_task.updated') {
      const task = item.payload as ChatBackgroundTask | null
      if (task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '') {
        if (task.ambient !== true) {
          const taskKey = typeof task.taskId === 'string' && task.taskId !== '' ? task.taskId : task.id
          tasks.set(taskKey, task)
        }
      }
    } else if (item.kind === 'subagent.updated') {
      const agent = item.payload as ChatSubagent | null
      if (agent !== null && typeof agent === 'object' && typeof agent.id === 'string' && agent.id !== '') {
        subagents.set(agent.id, agent)
      }
    }
  }
  return { tasks: [...tasks.values()], subagents: [...subagents.values()] }
}
