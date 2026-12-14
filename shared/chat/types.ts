import type { ChatAttachment, ChatItem, ChatQueueItem, ChatQueuePause, ChatRequest, ChatTurn } from '@shared/client/types/chat'

export interface ChatItemView {
  id: string
  ordinal: number
  turnId: string
  kind: string
  payload: any
  status?: string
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

export interface ChatTranscriptState {
  phase: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  turns: ChatTurn[]
  items: ChatItemView[]
  requests: ChatRequest[]
  streaming: Record<string, string>
  reasoning: Record<string, string>
  pending: PendingPrompt[]
  queue: ChatQueueItem[]
  queuePause: ChatQueuePause | null
  attachments: ChatAttachment[]
  hasMore: boolean
}

export const EMPTY_CHAT_STATE: ChatTranscriptState = {
  phase: 'idle',
  error: null,
  turns: [],
  items: [],
  requests: [],
  streaming: {},
  reasoning: {},
  pending: [],
  queue: [],
  queuePause: null,
  attachments: [],
  hasMore: false,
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
  return kind + ':' + (ordinal > 0 ? ordinal : turnId + ':' + JSON.stringify(data).slice(0, 32))
}

export function chatItemViewFrom(item: ChatItem): ChatItemView {
  const payload = parsePayload(item.payload)
  return {
    id: itemIdFor(item.kind, payload, item.turnId, item.ordinal),
    ordinal: item.ordinal,
    turnId: item.turnId,
    kind: item.kind,
    payload,
    updatedAt: Date.parse(item.updatedAt) || 0,
  }
}
