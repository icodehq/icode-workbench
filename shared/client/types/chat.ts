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
  startedAt: string
  endedAt?: string | null
}

export interface ChatItem {
  ordinal: number
  turnId: string
  kind: string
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
}
