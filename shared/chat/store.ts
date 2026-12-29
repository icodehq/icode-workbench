import {
  cancelChatTurn,
  deleteChatAttachment,
  deleteQueuedChatPrompt,
  getChatHistory,
  getSubagentChatHistory,
  listChatAttachments,
  listChatQueue,
  promptSession,
  resumeChatQueue,
  respondChatPermission,
  respondChatQuestion,
  sendQueuedChatPrompt,
  steerChat,
  steerQueuedChatPrompt,
  stopBackgroundTask as stopBackgroundTaskRequest,
  updateQueuedChatPrompt,
  uploadChatAttachment,
} from '@shared/client/api/chat'
import type {
  ChatAttachment,
  ChatEvent,
  ChatHistory,
  ChatQueueItem,
  ChatQueuePause,
  ChatQueueState,
  ChatRequest,
  ChatSubagentHistory,
  ChatTurn,
  PromptResult,
} from '@shared/client/types/chat'
import { subscribeChatEvents } from './events'
import {
  EMPTY_CHAT_STATE,
  chatItemViewFrom,
  itemIdFor,
  parsePayload,
  type ChatItemView,
  type ChatSubagentTranscript,
  type ChatTranscriptState,
} from './types'

/**
 * Transport for a chat store. The desktop uses the shared HTTP client; the
 * mobile app binds the same reducer to its pinned mobile API.
 */
export interface ChatStoreApi {
  prompt(
    hostId: string,
    sessionId: string,
    text: string,
    attachments?: string[],
    options?: { delivery?: 'queue-if-active' },
  ): Promise<PromptResult>
  cancelTurn(hostId: string, sessionId: string, turnId: string): Promise<{ ok: boolean }>
  respondPermission(
    hostId: string,
    sessionId: string,
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
  ): Promise<{ ok: boolean }>
  respondQuestion(
    hostId: string,
    sessionId: string,
    requestId: string,
    answers: string[],
  ): Promise<{ ok: boolean }>
  getHistory(
    hostId: string,
    sessionId: string,
    options?: { before?: number; limit?: number },
  ): Promise<ChatHistory>
  getSubagentHistory(
    hostId: string,
    sessionId: string,
    agentId: string,
    options?: { before?: number; limit?: number },
  ): Promise<ChatSubagentHistory>
  stopBackgroundTask(hostId: string, sessionId: string, taskId?: string): Promise<{ ok: boolean }>
  listQueue(hostId: string, sessionId: string): Promise<ChatQueueState>
  updateQueued(hostId: string, sessionId: string, queueId: string, text: string): Promise<{ ok: boolean }>
  deleteQueued(hostId: string, sessionId: string, queueId: string): Promise<{ ok: boolean }>
  steerQueued(hostId: string, sessionId: string, queueId: string): Promise<{ ok: boolean }>
  sendQueued(hostId: string, sessionId: string, queueId: string): Promise<PromptResult>
  resumeQueue(hostId: string, sessionId: string): Promise<{ started: boolean }>
  steer(hostId: string, sessionId: string, text: string): Promise<{ ok: boolean }>
  listAttachments(hostId: string, sessionId: string): Promise<{ attachments: ChatAttachment[] }>
  uploadAttachment(hostId: string, sessionId: string, file: File): Promise<{ attachment: ChatAttachment }>
  deleteAttachment(hostId: string, sessionId: string, attachmentId: string): Promise<{ ok: boolean }>
}

export const defaultChatStoreApi: ChatStoreApi = {
  prompt: promptSession,
  cancelTurn: cancelChatTurn,
  respondPermission: respondChatPermission,
  respondQuestion: respondChatQuestion,
  getHistory: getChatHistory,
  getSubagentHistory: getSubagentChatHistory,
  stopBackgroundTask: stopBackgroundTaskRequest,
  listQueue: listChatQueue,
  updateQueued: updateQueuedChatPrompt,
  deleteQueued: deleteQueuedChatPrompt,
  steerQueued: steerQueuedChatPrompt,
  sendQueued: sendQueuedChatPrompt,
  resumeQueue: resumeChatQueue,
  steer: steerChat,
  listAttachments: listChatAttachments,
  uploadAttachment: uploadChatAttachment,
  deleteAttachment: deleteChatAttachment,
}

let sequence = 0

function now(): string {
  return new Date().toISOString()
}

function activeTurnOf(turns: ChatTurn[]): ChatTurn | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (turn !== undefined && (turn.state === 'pending' || turn.state === 'streaming' || turn.state === 'waiting_input')) {
      return turn
    }
  }
  return null
}

export class ChatSessionStore {
  readonly hostId: string
  readonly sessionId: string
  private readonly api: ChatStoreApi
  private state: ChatTranscriptState = EMPTY_CHAT_STATE
  private readonly listeners = new Set<() => void>()
  private started = false
  private unsubscribeEvents: (() => void) | null = null
  private loading: Promise<void> | null = null
  private lastOrdinal = 0

  constructor(hostId: string, sessionId: string, api: ChatStoreApi = defaultChatStoreApi) {
    this.hostId = hostId
    this.sessionId = sessionId
    this.api = api
  }

  getSnapshot = (): ChatTranscriptState => this.state
  getSnapshotServer = (): ChatTranscriptState => EMPTY_CHAT_STATE

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.start()
    return () => {
      this.listeners.delete(listener)
    }
  }

  activeTurn(): ChatTurn | null {
    return activeTurnOf(this.state.turns)
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.unsubscribeEvents = subscribeChatEvents(this.hostId, this.sessionId, (events) => {
      this.applyEvents(events)
    })
    void this.reload()
  }

  /** Stop receiving host chat events. Used by screens that own their store. */
  dispose(): void {
    this.unsubscribeEvents?.()
    this.unsubscribeEvents = null
    this.listeners.clear()
  }

  async reload(): Promise<void> {
    if (this.loading !== null) return this.loading
    this.state = { ...this.state, phase: this.state.turns.length === 0 ? 'loading' : this.state.phase, error: null }
    this.emit()
    this.loading = this.load()
    try {
      await this.loading
    } finally {
      this.loading = null
    }
  }

  private async load(): Promise<void> {
    try {
      const [history, queueResult, attachmentResult] = await Promise.all([
        this.api.getHistory(this.hostId, this.sessionId, { limit: 300 }),
        this.api.listQueue(this.hostId, this.sessionId).catch(() => ({
          queue: [] as ChatQueueItem[],
          pause: null,
        })),
        this.api.listAttachments(this.hostId, this.sessionId).catch(() => ({ attachments: [] as ChatAttachment[] })),
      ])
      const ordered = history.items.map(chatItemViewFrom).sort((a, b) => a.ordinal - b.ordinal)
      // A resumed incarnation can append a fresh row for the same logical task
      // or subagent; keep the latest snapshot so transcript rows stay unique.
      const byId = new Map<string, ChatItemView>()
      for (const item of ordered) byId.set(item.id, item)
      const items = [...byId.values()].sort((a, b) => a.ordinal - b.ordinal)
      this.lastOrdinal = items.reduce((max, item) => Math.max(max, item.ordinal), 0)
      const streaming: Record<string, string> = {}
      if (history.streaming?.text) {
        streaming[history.streaming.turnId ?? ''] = history.streaming.text
      }
      this.state = {
        phase: 'ready',
        error: null,
        turns: history.turns.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
        items,
        requests: history.requests.slice(),
        streaming,
        reasoning: {},
        compacting: {},
        pending: this.state.pending,
        queue: queueResult.queue,
        queuePause: queueResult.pause ?? null,
        attachments: attachmentResult.attachments,
        hasMore: history.hasMore,
        supportsTaskStop: history.supportsTaskStop === true,
        subagentTranscripts: {},
        subagentStreaming: {},
        subagentReasoning: {},
      }
      this.emit()
    } catch (cause) {
      this.state = {
        ...this.state,
        phase: 'error',
        error: cause instanceof Error ? cause.message : 'The transcript could not be loaded.',
      }
      this.emit()
    }
  }

  applyEvents(events: ChatEvent[]): void {
    if (events.length === 0) return
    if (events.some((event) => event.type === 'transcript.changed')) {
      void this.reload()
      return
    }
    let state = this.state
    for (const event of events) state = this.applyEvent(state, event)
    this.state = state
    this.emit()
  }

  private applyEvent(state: ChatTranscriptState, event: ChatEvent): ChatTranscriptState {
    const data = parsePayload(event.data) ?? {}
    const turnId = event.turnId ?? data.turnId ?? ''
    const scopedAgentId = chatScopedAgentId(event.type, data)
    if (scopedAgentId !== '') {
      return applySubagentEvent(state, scopedAgentId, event, data, turnId)
    }
    if (event.ordinal > 0) {
      if (event.ordinal <= this.lastOrdinal && !state.items.some((item) => item.ordinal === event.ordinal)) {
        // The snapshot already covers this mutation.
        if (!isTransientMutation(event.type)) return state
      }
      this.lastOrdinal = Math.max(this.lastOrdinal, event.ordinal)
    }

    switch (event.type) {
      case 'message.delta':
        return {
          ...state,
          streaming: { ...state.streaming, [turnId]: (state.streaming[turnId] ?? '') + String(data.text ?? '') },
        }
      case 'reasoning.delta':
        return {
          ...state,
          reasoning: { ...state.reasoning, [turnId]: (state.reasoning[turnId] ?? '') + String(data.text ?? '') },
        }
      case 'message.completed':
        return upsertItem({
          ...state,
          streaming: { ...state.streaming, [turnId]: '' },
        }, event, turnId)
      case 'reasoning.completed':
        return upsertItem({
          ...state,
          reasoning: { ...state.reasoning, [turnId]: '' },
        }, event, turnId)
      case 'context.compacting': {
        const compacting = { ...state.compacting }
        if (data.active === false) delete compacting[turnId]
        else compacting[turnId] = true
        return { ...state, compacting }
      }
      case 'context.compacted':
      case 'context.compact_failed': {
        const compacting = { ...state.compacting }
        delete compacting[turnId]
        return upsertItem({ ...state, compacting }, event, turnId)
      }
      case 'tool.started':
      case 'tool.updated':
      case 'tool.completed':
      case 'file.changed':
      case 'plan.updated':
      case 'log':
      case 'auth.required':
      case 'subagent.updated':
      case 'background_task.updated':
        return upsertItem(state, event, turnId)
      case 'command.output': {
        const id = itemIdFor('tool.started', data, turnId, event.ordinal)
        const existing = state.items.find((item) => item.id === id)
        if (existing === undefined) return state
        const output = (existing.payload?.output ?? '') + String(data.text ?? data.data ?? '')
        return replaceItem(state, { ...existing, payload: { ...existing.payload, output } })
      }
      case 'turn.started':
        return {
          ...state,
          turns: mergeTurn(state.turns, turnId, { state: 'streaming', startedAt: now() }),
        }
      case 'turn.completed':
        return finishTurn(state, turnId, 'completed', data)
      case 'turn.failed':
        return finishTurn(state, turnId, 'failed', data)
      case 'turn.cancelled':
        return finishTurn(state, turnId, 'cancelled', data)
      case 'queue.updated': {
        const queue = Array.isArray(data.queue) ? data.queue as ChatQueueItem[] : []
        const pause = (data.pause ?? null) as ChatQueuePause | null
        return { ...state, queue, queuePause: pause }
      }
      case 'permission.requested':
      case 'question.requested':
        return upsertRequest(state, event, data, turnId)
      case 'permission.resolved':
      case 'question.resolved': {
        const requestId = String(data.requestId ?? '')
        const request = state.requests.find((entry) => entry.requestId === requestId)
        const resolved = resolveRequest(state, data)
        return {
          ...resolved,
          turns: resumeWaitingTurn(resolved.turns, turnId || request?.turnId || ''),
        }
      }
      case 'usage.updated': {
        const usage = data.usage
        return {
          ...state,
          turns: mergeTurn(state.turns, turnId, { usage }),
        }
      }
      case 'session.status':
        return state
      default:
        if (event.ordinal > 0) return upsertItem(state, event, turnId)
        return state
    }
  }

  async sendPrompt(text: string, attachmentIds: string[] = []): Promise<string> {
    const trimmed = text.trim()
    if (trimmed === '' && attachmentIds.length === 0) throw new Error('Message is empty')
    const pendingId = 'pending-' + String(++sequence)
    const selectedAttachments = this.state.attachments
      .filter((attachment) => attachmentIds.includes(attachment.attachmentId))
    const attachmentNames = selectedAttachments.map((attachment) => attachment.name)
    const attachmentRefs = selectedAttachments.map((attachment) => ({
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
    }))
    const pendingAttachments = attachmentRefs.map((attachment) => ({
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mime: attachment.mime,
    }))
    this.state = {
      ...this.state,
      pending: [...this.state.pending, { id: pendingId, text: trimmed, attachments: pendingAttachments }],
    }
    this.emit()
    try {
      // The host decides whether this is a send or a queue: a running turn
      // holds it, an idle session starts it. The client never guesses.
      const result = await this.api.prompt(this.hostId, this.sessionId, trimmed, attachmentIds, {
        delivery: 'queue-if-active',
      })
      this.state = {
        ...this.state,
        pending: this.state.pending.filter((entry) => entry.id !== pendingId),
        attachments: this.state.attachments.filter((attachment) => !attachmentIds.includes(attachment.attachmentId)),
      }
      if (result.queued === true) {
        this.emit()
        await this.reloadQueue()
        return result.queueId ?? ''
      }
      const turnId = result.turnId ?? ''
      if (turnId !== '') {
        this.state = {
          ...this.state,
          turns: mergeLocalTurn(this.state.turns, {
            turnId,
            state: 'pending',
            prompt: trimmed,
            attachments: attachmentNames,
            attachmentRefs,
            startedAt: now(),
          }),
        }
      }
      this.emit()
      return turnId
    } catch (cause) {
      this.state = {
        ...this.state,
        pending: this.state.pending.filter((entry) => entry.id !== pendingId),
      }
      this.emit()
      throw cause
    }
  }

  async uploadAttachment(file: File): Promise<ChatAttachment> {
    const result = await this.api.uploadAttachment(this.hostId, this.sessionId, file)
    this.state = { ...this.state, attachments: [...this.state.attachments, result.attachment] }
    this.emit()
    return result.attachment
  }

  async deleteAttachment(attachmentId: string): Promise<void> {
    await this.api.deleteAttachment(this.hostId, this.sessionId, attachmentId)
    this.state = {
      ...this.state,
      attachments: this.state.attachments.filter((attachment) => attachment.attachmentId !== attachmentId),
    }
    this.emit()
  }

  async reloadAttachments(): Promise<void> {
    try {
      const result = await this.api.listAttachments(this.hostId, this.sessionId)
      this.state = { ...this.state, attachments: result.attachments }
      this.emit()
    } catch {
      // Staged attachments are best effort; the transcript remains usable.
    }
  }

  async updateQueued(queueId: string, text: string): Promise<void> {
    await this.api.updateQueued(this.hostId, this.sessionId, queueId, text)
    await this.reloadQueue()
  }

  async deleteQueued(queueId: string): Promise<void> {
    await this.api.deleteQueued(this.hostId, this.sessionId, queueId)
    await Promise.all([this.reloadQueue(), this.reloadAttachments()])
  }

  async steerQueued(queueId: string): Promise<void> {
    await this.api.steerQueued(this.hostId, this.sessionId, queueId)
    await this.reloadQueue()
  }

  async steerActive(text: string): Promise<void> {
    const trimmed = text.trim()
    if (trimmed === '') return
    await this.api.steer(this.hostId, this.sessionId, trimmed)
  }

  /** Load the next older page; resolves to the number of new items it added. */
  async loadOlder(): Promise<number> {
    if (!this.state.hasMore) return 0
    const oldest = this.state.items.reduce((min, item) => Math.min(min, item.ordinal), Number.MAX_SAFE_INTEGER)
    if (!Number.isFinite(oldest)) return 0
    const history = await this.api.getHistory(this.hostId, this.sessionId, { before: oldest, limit: 200 })
    const known = new Set(this.state.items.map((item) => item.id))
    const older = history.items
      .map(chatItemViewFrom)
      .filter((item) => !known.has(item.id))
    this.state = {
      ...this.state,
      items: [...older, ...this.state.items].sort((a, b) => a.ordinal - b.ordinal),
      turns: history.turns.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
      requests: history.requests.slice(),
      hasMore: history.hasMore,
    }
    this.emit()
    return older.length
  }

  /** Load one subagent's own transcript, optionally its next older page. */
  async loadSubagentHistory(
    agentId: string,
    options: { before?: number } = {},
  ): Promise<number> {
    const current = subagentTranscriptOf(this.state, agentId)
    if (options.before === undefined && current.loaded && current.error === null) return 0
    if (current.loading) return 0
    this.state = {
      ...this.state,
      subagentTranscripts: {
        ...this.state.subagentTranscripts,
        [agentId]: { ...current, loading: true, error: null },
      },
    }
    this.emit()
    try {
      const history = await this.api.getSubagentHistory(this.hostId, this.sessionId, agentId, {
        limit: 200,
        ...(options.before === undefined ? {} : { before: options.before }),
      })
      const fetched = history.items.map(chatItemViewFrom)
      const latest = subagentTranscriptOf(this.state, agentId)
      const items = mergeItemViews(latest.items, fetched)
      this.state = {
        ...this.state,
        subagentTranscripts: {
          ...this.state.subagentTranscripts,
          [agentId]: {
            items,
            hasMore: history.hasMore,
            loaded: true,
            loading: false,
            error: null,
          },
        },
      }
      this.emit()
      return fetched.length
    } catch (cause) {
      this.state = {
        ...this.state,
        subagentTranscripts: {
          ...this.state.subagentTranscripts,
          [agentId]: {
            ...subagentTranscriptOf(this.state, agentId),
            loading: false,
            error: cause instanceof Error ? cause.message : 'The subagent transcript could not be loaded.',
          },
        },
      }
      this.emit()
      return 0
    }
  }

  /** Stop one background task, or every live task when taskId is omitted. */
  async stopBackgroundTask(taskId?: string): Promise<void> {
    await this.api.stopBackgroundTask(this.hostId, this.sessionId, taskId)
  }

  async reloadQueue(): Promise<void> {
    try {
      const result = await this.api.listQueue(this.hostId, this.sessionId)
      this.state = { ...this.state, queue: result.queue, queuePause: result.pause ?? null }
      this.emit()
    } catch {
      // Queue visibility is best effort; the transcript remains usable.
    }
  }

  /** Start one waiting prompt now, as its own turn. */
  async sendQueued(queueId: string): Promise<void> {
    const queued = this.state.queue.find((entry) => entry.queueId === queueId)
    const result = await this.api.sendQueued(this.hostId, this.sessionId, queueId)
    const turnId = result.turnId ?? ''
    if (turnId !== '') {
      const prompt = queued?.text ?? ''
      const attachments = queued?.attachments ?? []
      const existing = this.state.turns.find((entry) => entry.turnId === turnId)
      this.state = {
        ...this.state,
        turns: existing === undefined
          ? mergeLocalTurn(this.state.turns, {
              turnId,
              state: 'pending',
              prompt,
              ...(attachments.length > 0 ? { attachments } : {}),
              startedAt: now(),
            })
          : this.state.turns.map((entry) => entry.turnId === turnId
            ? {
                ...entry,
                ...(entry.prompt === '' && prompt !== '' ? { prompt } : {}),
                ...(entry.attachments === undefined && attachments.length > 0
                  ? { attachments }
                  : {}),
              }
            : entry),
      }
      this.emit()
    }
    await this.reloadQueue()
  }

  /** Lift a paused queue and let the host dispatch its head when idle. */
  async resumeQueue(): Promise<boolean> {
    const result = await this.api.resumeQueue(this.hostId, this.sessionId)
    await this.reloadQueue()
    return result.started
  }

  async cancelActive(): Promise<void> {
    const turn = this.activeTurn()
    if (turn === null) return
    await this.api.cancelTurn(this.hostId, this.sessionId, turn.turnId)
  }

  async respondPermission(requestId: string, decision: 'allow' | 'always' | 'deny'): Promise<void> {
    await this.api.respondPermission(this.hostId, this.sessionId, requestId, decision)
    const request = this.state.requests.find((entry) => entry.requestId === requestId)
    this.state = {
      ...this.state,
      requests: this.state.requests.map((entry) => entry.requestId === requestId
        ? {
            ...entry,
            state: 'answered',
            response: { requestId, decision },
            resolvedAt: now(),
          }
        : entry),
      turns: resumeWaitingTurn(this.state.turns, request?.turnId ?? ''),
    }
    this.emit()
  }

  async respondQuestion(requestId: string, answers: string[]): Promise<void> {
    await this.api.respondQuestion(this.hostId, this.sessionId, requestId, answers)
    const request = this.state.requests.find((entry) => entry.requestId === requestId)
    this.state = {
      ...this.state,
      requests: this.state.requests.map((entry) => entry.requestId === requestId
        ? {
            ...entry,
            state: 'answered',
            response: { requestId, answers },
            resolvedAt: now(),
          }
        : entry),
      turns: resumeWaitingTurn(this.state.turns, request?.turnId ?? ''),
    }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

function isTransientMutation(type: string): boolean {
  return type === 'tool.updated' || type === 'command.output' || type === 'message.delta' || type === 'reasoning.delta'
}

function chatScopedAgentId(kind: string, data: any): string {
  if (kind === 'subagent.updated' || kind === 'background_task.updated') return ''
  return typeof data?.agentId === 'string' ? data.agentId : ''
}

function itemFromEvent(
  existing: ChatItemView | undefined,
  event: ChatEvent,
  data: any,
  turnId: string,
): ChatItemView {
  const kind = event.type
  const id = itemIdFor(kind === 'auth.required' ? 'log' : kind, data, turnId, event.ordinal)
  const replacePayload = kind === 'subagent.updated' || kind === 'background_task.updated'
  const payload = existing === undefined || replacePayload
    ? { ...data }
    : { ...existing.payload, ...data }
  return {
    id,
    ordinal: existing?.ordinal ?? event.ordinal,
    turnId: existing?.turnId ?? turnId,
    kind: kind === 'tool.updated' && existing !== undefined ? existing.kind : kind,
    payload: kind === 'auth.required'
      ? {
          level: 'warning',
          code: 'auth_required',
          title: 'Sign in to continue',
          message: String(data.message ?? 'The agent needs you to sign in.'),
        }
      : payload,
    status: event.status ?? (kind === 'tool.completed' ? 'completed' : kind === 'tool.started' ? 'running' : existing?.status),
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  }
}

function upsertItems(items: ChatItemView[], event: ChatEvent, data: any, turnId: string): ChatItemView[] {
  const id = itemIdFor(event.type === 'auth.required' ? 'log' : event.type, data, turnId, event.ordinal)
  const existing = items.find((item) => item.id === id)
  const item = itemFromEvent(existing, event, data, turnId)
  if (existing === undefined) {
    return [...items, item].sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id))
  }
  return items.map((entry) => entry.id === item.id ? item : entry)
}

function upsertItem(state: ChatTranscriptState, event: ChatEvent, turnId: string): ChatTranscriptState {
  const data = parsePayload(event.data) ?? {}
  const id = itemIdFor(event.type === 'auth.required' ? 'log' : event.type, data, turnId, event.ordinal)
  const existing = state.items.find((item) => item.id === id)
  const item = itemFromEvent(existing, event, data, turnId)
  if (existing === undefined) {
    return { ...state, items: [...state.items, item].sort((a, b) => a.ordinal - b.ordinal) }
  }
  return replaceItem(state, item)
}

function subagentTranscriptOf(state: ChatTranscriptState, agentId: string): ChatSubagentTranscript {
  return state.subagentTranscripts[agentId] ?? {
    items: [],
    hasMore: false,
    loaded: false,
    loading: false,
    error: null,
  }
}

function updateSubagentTranscript(
  state: ChatTranscriptState,
  agentId: string,
  update: (transcript: ChatSubagentTranscript) => ChatSubagentTranscript,
): ChatTranscriptState {
  const transcript = update(subagentTranscriptOf(state, agentId))
  return {
    ...state,
    subagentTranscripts: { ...state.subagentTranscripts, [agentId]: transcript },
  }
}

function applySubagentEvent(
  state: ChatTranscriptState,
  agentId: string,
  event: ChatEvent,
  data: any,
  turnId: string,
): ChatTranscriptState {
  switch (event.type) {
    case 'message.delta':
      return {
        ...state,
        subagentStreaming: {
          ...state.subagentStreaming,
          [agentId]: (state.subagentStreaming[agentId] ?? '') + String(data.text ?? ''),
        },
      }
    case 'reasoning.delta':
      return {
        ...state,
        subagentReasoning: {
          ...state.subagentReasoning,
          [agentId]: (state.subagentReasoning[agentId] ?? '') + String(data.text ?? ''),
        },
      }
    case 'message.completed': {
      const streaming = { ...state.subagentStreaming }
      delete streaming[agentId]
      return {
        ...updateSubagentTranscript(state, agentId, (transcript) => ({
          ...transcript,
          items: upsertItems(transcript.items, event, data, turnId),
        })),
        subagentStreaming: streaming,
      }
    }
    case 'reasoning.completed': {
      const reasoning = { ...state.subagentReasoning }
      delete reasoning[agentId]
      return {
        ...updateSubagentTranscript(state, agentId, (transcript) => ({
          ...transcript,
          items: upsertItems(transcript.items, event, data, turnId),
        })),
        subagentReasoning: reasoning,
      }
    }
    case 'tool.started':
    case 'tool.updated':
    case 'tool.completed':
    case 'file.changed':
    case 'plan.updated':
    case 'log':
    case 'auth.required':
      return updateSubagentTranscript(state, agentId, (transcript) => ({
        ...transcript,
        items: upsertItems(transcript.items, event, data, turnId),
      }))
    case 'command.output': {
      const id = itemIdFor('tool.started', data, turnId, event.ordinal)
      return updateSubagentTranscript(state, agentId, (transcript) => ({
        ...transcript,
        items: transcript.items.map((item) => {
          if (item.id !== id) return item
          return {
            ...item,
            payload: {
              ...item.payload,
              output: String(item.payload?.output ?? '') + String(data.text ?? data.data ?? ''),
            },
            updatedAt: Date.now(),
          }
        }),
      }))
    }
    default:
      if (event.ordinal > 0) {
        return updateSubagentTranscript(state, agentId, (transcript) => ({
          ...transcript,
          items: upsertItems(transcript.items, event, data, turnId),
        }))
      }
      return state
  }
}

function mergeItemViews(current: readonly ChatItemView[], fetched: readonly ChatItemView[]): ChatItemView[] {
  const byId = new Map(current.map((item) => [item.id, item] as const))
  for (const item of fetched) {
    const existing = byId.get(item.id)
    if (existing === undefined || item.updatedAt >= existing.updatedAt) {
      byId.set(item.id, item)
    }
  }
  return [...byId.values()].sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id))
}

function replaceItem(state: ChatTranscriptState, item: ChatItemView): ChatTranscriptState {
  return { ...state, items: state.items.map((entry) => entry.id === item.id ? item : entry) }
}

function mergeTurn(
  turns: ChatTurn[],
  turnId: string,
  patch: Partial<ChatTurn>,
): ChatTurn[] {
  if (turnId === '') return turns
  const existing = turns.find((turn) => turn.turnId === turnId)
  if (existing === undefined) {
    return [...turns, {
      turnId,
      state: 'pending',
      prompt: '',
      startedAt: now(),
      ...patch,
    } as ChatTurn]
  }
  return turns.map((turn) => turn.turnId === turnId ? { ...turn, ...patch } : turn)
}

function mergeLocalTurn(turns: ChatTurn[], turn: ChatTurn): ChatTurn[] {
  const existing = turns.find((entry) => entry.turnId === turn.turnId)
  if (existing === undefined) return [...turns, turn]
  return turns.map((entry) => entry.turnId === turn.turnId ? { ...entry, ...turn } : entry)
}

/** A resolved request lets the host resume the waiting turn as streaming. */
function resumeWaitingTurn(turns: ChatTurn[], turnId: string): ChatTurn[] {
  if (turnId === '') return turns
  return turns.map((entry) => entry.turnId === turnId && entry.state === 'waiting_input'
    ? { ...entry, state: 'streaming' }
    : entry)
}

function finishTurn(
  state: ChatTranscriptState,
  turnId: string,
  turnState: string,
  data: any,
): ChatTranscriptState {
  const patch: Partial<ChatTurn> = {
    state: turnState,
    endedAt: now(),
  }
  if (turnState === 'completed') patch.stopReason = data.stopReason
  if (turnState === 'failed') {
    patch.errorCode = 'turn_failed'
    patch.errorMessage = data.reason ?? 'The turn failed.'
  }
  const compacting = { ...state.compacting }
  delete compacting[turnId]
  return {
    ...state,
    turns: mergeTurn(state.turns, turnId, patch),
    streaming: { ...state.streaming, [turnId]: '' },
    reasoning: { ...state.reasoning, [turnId]: '' },
    compacting,
  }
}

function upsertRequest(
  state: ChatTranscriptState,
  event: ChatEvent,
  data: any,
  turnId: string,
): ChatTranscriptState {
  const requestId = String(data.requestId ?? '')
  if (requestId === '') return state
  const kind = event.type === 'question.requested' ? 'question' : 'permission'
  const existing = state.requests.find((request) => request.requestId === requestId)
  const request: ChatRequest = {
    requestId,
    turnId: turnId || undefined,
    kind,
    state: 'pending',
    payload: existing?.payload ?? data,
    createdAt: existing?.createdAt ?? now(),
    resolvedAt: existing?.resolvedAt ?? null,
  }
  return {
    ...state,
    requests: existing === undefined
      ? [...state.requests, request]
      : state.requests.map((entry) => entry.requestId === requestId ? { ...entry, ...request } : entry),
  }
}

function resolveRequest(state: ChatTranscriptState, data: any): ChatTranscriptState {
  const requestId = String(data.requestId ?? '')
  if (requestId === '') return state
  return {
    ...state,
    requests: state.requests.map((request) => request.requestId === requestId
      ? {
          ...request,
          state: 'answered',
          response: data,
          resolvedAt: now(),
        }
      : request),
  }
}
