export interface ChatEvent {
  sessionId: string
  turnId?: string
  ordinal: number
  type: string
  status?: string
  data?: unknown
}

export interface ChatTurnAttachment {
  attachmentId: string
  name: string
  mime: string
  size: number
}

export interface ChatTurn {
  turnId: string
  state: string
  prompt: string
  /** Attachment names; kept for compatibility with legacy turns and hosts. */
  attachments?: string[]
  /** Attachment metadata for turns whose host recorded it. */
  attachmentRefs?: ChatTurnAttachment[]
  stopReason?: string
  errorCode?: string
  errorMessage?: string
  usage?: unknown
  /** Host-initiated turns are tagged; 'worker' marks a Bot worker report. */
  origin?: string
  originRef?: string
  startedAt: string
  endedAt?: string | null
}

export interface ChatItem {
  ordinal: number
  turnId: string
  kind: string
  agentId?: string
  payload?: unknown
  createdAt: string
  updatedAt: string
}

export interface ChatRequest {
  requestId: string
  turnId?: string
  kind: string
  state: string
  payload?: unknown
  response?: unknown
  createdAt: string
  resolvedAt?: string | null
}

export interface ChatStreaming {
  turnId?: string
  text: string
}

export interface ChatQueueItem {
  queueId: string
  position: number
  text: string
  attachments?: string[]
  author?: string
  createdAt: string
}

/** Why the host holds a chat's waiting queue. */
export interface ChatQueuePause {
  reason: 'stopped' | 'failed' | 'restarted' | string
  at: string
}

export interface ChatQueueState {
  queue: ChatQueueItem[]
  pause?: ChatQueuePause | null
}

/** The host's decision for one chat send. */
export interface PromptResult {
  turnId?: string
  queueId?: string
  queued?: boolean
}

export interface ChatCommand {
  name: string
  description?: string
  kind: 'command' | 'skill' | string
  argumentHint?: string
  aliases?: string[]
  builtin?: boolean
  path?: string
  scope?: string
}

export interface ChatAttachment {
  attachmentId: string
  name: string
  mime: string
  size: number
  createdAt: string
}

export interface ChatHistory {
  turns: ChatTurn[]
  items: ChatItem[]
  requests: ChatRequest[]
  streaming?: ChatStreaming | null
  hasMore: boolean
  supportsTaskStop?: boolean
}

export interface ChatSubagentHistory {
  items: ChatItem[]
  hasMore: boolean
}

export type ChatBackgroundTaskKind = 'agent' | 'workflow' | 'command' | 'monitor' | 'unknown'
export type ChatBackgroundTaskState =
  | 'working'
  | 'monitoring'
  | 'waiting'
  | 'blocked'
  | 'done'
  | 'idle'
  | 'unverifiable'

export interface ChatBackgroundTask {
  id: string
  taskId?: string
  runId?: string
  kind: ChatBackgroundTaskKind
  label: string
  description?: string
  state: ChatBackgroundTaskState
  startedAt?: number
  settledAt?: number
  totalTokens?: number
  durationMs?: number
  outputFile?: string
  summary?: string
  error?: string
  parentTaskId?: string
  toolUseId?: string
  agentId?: string
  backgrounded?: boolean
  ambient?: boolean
  skipTranscript?: boolean
}

export type ChatSubagentState =
  | 'working'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'idle'
  | 'unverifiable'

export interface ChatSubagent {
  id: string
  runId?: string
  groupId: string
  parentId?: string
  label: string
  agentType?: string
  model?: string
  effort?: string
  state: ChatSubagentState
  startedAt?: number
  settledAt?: number
  totalTokens?: number
  prompt?: string
  operation?: { toolName: string; input?: string }
  lastMessage?: string
  backgrounded?: boolean
  taskId?: string
}

export interface ChatSubagentOperation {
  toolName: string
  input?: string
}
