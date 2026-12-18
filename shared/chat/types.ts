import type { ChatAttachment, ChatItem, ChatQueueItem, ChatQueuePause, ChatRequest, ChatTurn } from '@shared/client/types/chat'

export interface ChatItemView {
  id: string
  ordinal: number
  turnId: string
  kind: string
  agentId?: string
  payload: any
  status?: string
  createdAt?: number
  updatedAt: number
}

export interface ChatUserAttachment {
  attachmentId?: string
  name: string
  mime?: string
}

export interface PendingPrompt {
  id: string
  text: string
  attachments?: ChatUserAttachment[]
}

export interface ChatSubagentTranscript {
  items: ChatItemView[]
  hasMore: boolean
  loaded: boolean
  loading: boolean
  error: string | null
}

export interface ChatTranscriptState {
  phase: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  turns: ChatTurn[]
  items: ChatItemView[]
  requests: ChatRequest[]
  streaming: Record<string, string>
  reasoning: Record<string, string>
  compacting: Record<string, boolean>
  pending: PendingPrompt[]
  queue: ChatQueueItem[]
  queuePause: ChatQueuePause | null
  attachments: ChatAttachment[]
  hasMore: boolean
  supportsTaskStop: boolean
  subagentTranscripts: Record<string, ChatSubagentTranscript>
  subagentStreaming: Record<string, string>
  subagentReasoning: Record<string, string>
}

export const EMPTY_CHAT_STATE: ChatTranscriptState = {
  phase: 'idle',
  error: null,
  turns: [],
  items: [],
  requests: [],
  streaming: {},
  reasoning: {},
  compacting: {},
  pending: [],
  queue: [],
  queuePause: null,
  attachments: [],
  hasMore: false,
  supportsTaskStop: false,
  subagentTranscripts: {},
  subagentStreaming: {},
  subagentReasoning: {},
}

export function parsePayload(value: unknown): any {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  return value
}

export function itemIdFor(kind: string, payload: any, turnId: string, ordinal: number): string {
  const data = payload ?? {}
  if (kind === 'message.completed') {
    return 'message:' + (data.messageId ?? turnId + ':' + ordinal)
  }
  if (kind === 'reasoning.completed') {
    return 'reasoning:' + (data.reasoningId ?? turnId + ':' + ordinal)
  }
  if (kind === 'tool.started' || kind === 'tool.updated' || kind === 'tool.completed') {
    return 'tool:' + (data.toolCallId ?? turnId + ':' + ordinal)
  }
  if (kind === 'file.changed') {
    return 'file:' + (data.toolCallId ?? turnId + ':' + ordinal)
  }
  if (kind === 'plan.updated') {
    return 'plan:' + (data.planId ?? turnId + ':' + ordinal)
  }
  if (kind === 'log') {
    return 'log:' + (ordinal > 0 ? ordinal : turnId + ':' + String(data.text ?? '').slice(0, 24))
  }
  if (kind === 'subagent.updated') {
    return 'subagent:' + (data.id ?? turnId + ':' + ordinal)
  }
  if (kind === 'background_task.updated') {
    // A task keeps one logical identity across runs/incarnations; prefer the
    // CLI task id over the adapter's record id (which can add a run suffix).
    const taskId = typeof data.taskId === 'string' && data.taskId !== '' ? data.taskId : data.id
    return 'background-task:' + (taskId ?? turnId + ':' + ordinal)
  }
  return kind + ':' + (ordinal > 0 ? ordinal : turnId + ':' + JSON.stringify(data).slice(0, 32))
}

export function chatItemViewFrom(item: ChatItem): ChatItemView {
  const payload = parsePayload(item.payload)
  return {
    id: itemIdFor(item.kind, payload, item.turnId, item.ordinal),
    ordinal: item.ordinal,
    turnId: item.turnId,
    kind: item.kind,
    ...(item.agentId === undefined || item.agentId === '' ? {} : { agentId: item.agentId }),
    payload,
    createdAt: Date.parse(item.createdAt) || 0,
    updatedAt: Date.parse(item.updatedAt) || 0,
  }
}
