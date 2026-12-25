export type SessionState = 'starting' | 'live' | 'exited' | 'failed' | 'unavailable'

export interface SessionError {
  code: string
  message: string
}

export type ActivityState = 'unknown' | 'idle' | 'working' | 'waiting'
export type ActivityOutcome = 'completed' | 'failed'
export type ActivityAttentionKind = 'permission' | 'question'
export type ActivityWorkingMode = 'monitoring'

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
  /** Set when a working state is held open by background shells or monitors. */
  workingMode?: ActivityWorkingMode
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

export type SessionKind = 'terminal' | 'chat'
export type ChatPermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access'

export interface Session {
  id: string
  worktreeId: string
  /** Set for Bot chat sessions; worktreeId is empty in that case. */
  botId?: string
  botHome?: boolean
  archived?: boolean
  title: string
  kind?: SessionKind
  harness: string
  /** Empty starts the harness on the machine's own CLI configuration. */
  providerId: string
  /** Absent or "default" means the harness's own prompts; "unattended" is explicit. */
  approvalMode?: 'default' | 'unattended'
  /** Structured chat permission mode; absent for terminal sessions. */
  permissionMode?: ChatPermissionMode
  /** Worktree-relative starting folder for shell sessions; absent at the root. */
  cwd?: string
  /** Mode the adapter actually applied when it differs from the request. */
  effectivePermissionMode?: ChatPermissionMode
  state: SessionState
  incarnationId?: string
  exitCode: number | null
  exitRequested: boolean
  error: SessionError | null
  resumeAvailable: boolean
  /** The last terminal transition, used for attention ages. */
  exitedAt?: string | null
  /** A person already acknowledged this session's failed / unexpected exit. */
  attentionAcked?: boolean
  createdAt: string
  updatedAt: string
  activity?: ActivitySummary
}
