export type SessionState = 'starting' | 'live' | 'exited' | 'failed' | 'unavailable'

export interface SessionError {
  code: string
  message: string
}

export type ActivityState = 'unknown' | 'idle' | 'working' | 'waiting'
export type ActivityOutcome = 'completed' | 'failed'
export type ActivityAttentionKind = 'permission' | 'question'

export interface ActivitySubagent {
  id: string
  label: string
  state: string
  toolName: string | null
  kind: ActivityAttentionKind | null
}

/** What the agent is doing, as reported by hooks, titles, or plugins. */
export interface ActivitySummary {
  state: ActivityState
  toolName: string | null
  unread: boolean
  outcome: ActivityOutcome | null
  /** Unix milliseconds when the current activity state began. */
  since: number
  source: string
  prompt: string | null
  message: string | null
  attentionKind: ActivityAttentionKind | null
  subagents: ActivitySubagent[]
}

export interface Session {
  id: string
  worktreeId: string
  title: string
  harness: string
  providerId: string
  /** Absent or "default" means the harness's own prompts; "unattended" is explicit. */
  approvalMode?: 'default' | 'unattended'
  state: SessionState
  incarnationId?: string
  exitCode: number | null
  exitRequested: boolean
  error: SessionError | null
  resumeAvailable: boolean
  createdAt: string
  updatedAt: string
  activity?: ActivitySummary
}
