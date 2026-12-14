import type { ChatRequest, ChatTurn } from '@shared/client/types/chat'
import type { ChatItemView, ChatTranscriptState, ChatUserAttachment } from './types'

export interface ChatToolRow {
  id: string
  name: string
  title: string
  status: string
  output: string
  diff: string
  path: string
}

export type ChatRow =
  | { kind: 'user'; id: string; text: string; attachments?: ChatUserAttachment[]; pending?: boolean }
  | { kind: 'assistant'; id: string; text: string; paceKey?: string; streaming?: boolean }
  | { kind: 'reasoning'; id: string; text: string; title?: string; reasoningKey?: string }
  | { kind: 'tools'; id: string; items: ChatToolRow[] }
  | { kind: 'file'; id: string; path: string; diff: string; additions: number; deletions: number }
  | { kind: 'plan'; id: string; text: string; steps: string[] }
  | { kind: 'notice'; id: string; level: 'info' | 'warning' | 'error'; title: string; message?: string; details?: string }
  | { kind: 'receipt'; id: string; title: string; answer: string; by: string }

/** The active turn's frontier: the live activity line drawn after the rows. */
export interface ChatLiveLine {
  turnId: string
  label: 'thinking' | 'working'
  reasoning: { text: string; key: string } | null
}

export interface ChatProjection {
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
  pendingRequests: ChatRequest[]
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A readable target when the provider omits a title: command, path, query, URL, or description. */
function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return input.trim()
  if (input === null || typeof input !== 'object') return ''
  const record = input as Record<string, unknown>
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'text']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function toolRows(turn: ChatTurn, items: ChatItemView[]): ChatToolRow[] {
  const merged = new Map<string, ChatToolRow>()
  for (const item of items) {
    if (!item.kind.startsWith('tool.')) continue
    const payload = item.payload ?? {}
    const toolId = String(payload.toolCallId ?? item.id)
    const current = merged.get(toolId)
    const input = payload.input ?? {}
    const name = textOf(payload.name) || current?.name || 'Tool'
    const command = textOf(payload.command) || textOf(input.command)
    const path = textOf(payload.path) || textOf(input.path) || textOf(input.file_path)
    const title = textOf(payload.title) || command || path || summarizeToolInput(input) || current?.title || ''
    const resultText = textOf(payload.result)
      || (payload.result === undefined || payload.result === null ? '' : JSON.stringify(payload.result, null, 2))
    const output = textOf(payload.output) || resultText
    const failed = payload.isError === true || payload.status === 'failed'
    const status = failed
      ? 'failed'
      : item.kind === 'tool.completed' || turn.state === 'completed'
        ? 'completed'
        : 'running'
    merged.set(toolId, {
      id: toolId,
      name,
      title,
      status: current?.status === 'failed' ? 'failed' : status,
      output: output || current?.output || (payload.exitCode !== undefined ? 'exit ' + String(payload.exitCode) : ''),
      diff: textOf(payload.diff) || current?.diff || '',
      path: path || current?.path || '',
    })
  }
  return [...merged.values()]
}

function receiptFor(request: ChatRequest): ChatRow {
  const payload = (request.payload ?? {}) as Record<string, unknown>
  const response = (request.response ?? {}) as Record<string, unknown>
  const answers = Array.isArray(response.answers) ? response.answers.map(String) : []
  const answer = request.kind === 'question'
    ? answers.join(', ') || request.state
    : String(response.decision ?? request.state)
  return {
    kind: 'receipt',
    id: 'receipt:' + request.requestId,
    title: request.kind === 'question'
      ? textOf(payload.question) || 'Question'
      : textOf(payload.title) || 'Permission',
    answer,
    by: 'Answered',
  }
}

function turnAttachments(turn: ChatTurn): ChatUserAttachment[] | undefined {
  if (turn.attachmentRefs !== undefined && turn.attachmentRefs.length > 0) {
    return turn.attachmentRefs.map((ref) => ({
      attachmentId: ref.attachmentId,
      name: ref.name,
      mime: ref.mime,
    }))
  }
  if (turn.attachments !== undefined && turn.attachments.length > 0) {
    return turn.attachments.map((name) => ({ name }))
  }
  return undefined
}

export function projectChat(state: ChatTranscriptState): ChatProjection {
  const rows: ChatRow[] = []
  let liveLine: ChatLiveLine | null = null
  const turns = state.turns.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  for (const turn of turns) {
    const attachments = turnAttachments(turn)
    if (turn.prompt !== '' || (attachments !== undefined && attachments.length > 0)) {
      rows.push({ kind: 'user', id: 'user:' + turn.turnId, text: turn.prompt, attachments })
    }
    const items = state.items
      .filter((item) => item.turnId === turn.turnId)
      .sort((a, b) => a.ordinal - b.ordinal)
    const tools = toolRows(turn, items)
    let toolsPlaced = false
    let lastAssistantIndex = -1
    let sawReasoning = false
    for (const item of items) {
      if (item.kind.startsWith('tool.')) {
        if (!toolsPlaced && tools.length > 0) {
          rows.push({ kind: 'tools', id: 'tools:' + turn.turnId, items: tools })
          toolsPlaced = true
        }
        continue
      }
      const payload = item.payload ?? {}
      if (item.kind === 'message.completed' && textOf(payload.text) !== '') {
        rows.push({ kind: 'assistant', id: item.id, text: textOf(payload.text) })
        lastAssistantIndex = rows.length - 1
      } else if (item.kind === 'reasoning.completed' && textOf(payload.text) !== '') {
        rows.push({
          kind: 'reasoning',
          id: item.id,
          title: 'Thought for a moment',
          text: textOf(payload.text),
          // The live line keys its thought by turn; the first settled block
          // keeps that key so an opened thought stays open.
          ...(sawReasoning ? {} : { reasoningKey: 'reasoning:' + turn.turnId }),
        })
        sawReasoning = true
      } else if (item.kind === 'file.changed') {
        rows.push({
          kind: 'file',
          id: item.id,
          path: textOf(payload.path) || textOf(payload.filePath) || 'Changed file',
          diff: textOf(payload.diff),
          additions: Number(payload.additions ?? 0),
          deletions: Number(payload.deletions ?? 0),
        })
      } else if (item.kind === 'plan.updated') {
        const steps = Array.isArray(payload.steps) ? payload.steps.map((step: any) => String(step.text ?? step)) : []
        rows.push({ kind: 'plan', id: item.id, text: textOf(payload.text), steps })
      } else if (item.kind === 'auth.required') {
        rows.push({
          kind: 'notice',
          id: item.id,
          level: 'warning',
          title: textOf(payload.title) || 'Sign in to continue',
          message: textOf(payload.message),
        })
      } else if (item.kind === 'log') {
        const text = textOf(payload.text)
        if (text === '' || text.includes('Model metadata')) continue
        rows.push({
          kind: 'notice',
          id: item.id,
          level: 'info',
          title: textOf(payload.stream) ? 'Agent log · ' + textOf(payload.stream) : 'Agent log',
          message: text.slice(0, 800),
        })
      }
    }
    if (!toolsPlaced && tools.length > 0) {
      rows.push({ kind: 'tools', id: 'tools:' + turn.turnId, items: tools })
    }
    const live = state.streaming[turn.turnId] ?? ''
    const liveReasoning = state.reasoning[turn.turnId] ?? ''
    if (live !== '') {
      rows.push({
        kind: 'assistant',
        id: 'stream:' + turn.turnId,
        text: live,
        paceKey: 'stream:' + turn.turnId,
        streaming: true,
      })
    } else if (lastAssistantIndex >= 0) {
      // The just-settled message keeps the live row's pacing key so a tail
      // still revealing finishes in place instead of jumping to full text.
      const last = rows[lastAssistantIndex]
      if (last !== undefined && last.kind === 'assistant') {
        rows[lastAssistantIndex] = { ...last, paceKey: 'stream:' + turn.turnId }
      }
    }
    // A turn accepted by the host is working even before its first settled
    // item arrives; showing the indicator immediately prevents the transcript
    // from looking like the send failed.
    if (turn.state === 'streaming' || turn.state === 'pending') {
      liveLine = {
        turnId: turn.turnId,
        label: liveReasoning !== '' ? 'thinking' : 'working',
        reasoning: liveReasoning !== ''
          ? { text: liveReasoning, key: 'reasoning:' + turn.turnId }
          : null,
      }
    }
    if (turn.state === 'failed') {
      rows.push({
        kind: 'notice',
        id: 'turn-failed:' + turn.turnId,
        level: 'error',
        title: 'Turn failed',
        message: turn.errorMessage || 'The turn failed.',
      })
    } else if (turn.state === 'cancelled') {
      rows.push({
        kind: 'notice',
        id: 'turn-cancelled:' + turn.turnId,
        level: 'warning',
        title: 'Turn stopped',
        message: 'You stopped this turn.',
      })
    }
    for (const request of state.requests) {
      if (request.state === 'pending') continue
      if (request.turnId === turn.turnId) rows.push(receiptFor(request))
    }
  }
  for (const request of state.requests) {
    if (request.state === 'pending' || request.turnId !== undefined) continue
    rows.push(receiptFor(request))
  }
  for (const pending of state.pending) {
    rows.push({ kind: 'user', id: 'pending:' + pending.id, text: pending.text, attachments: pending.attachments, pending: true })
  }
  // A just-sent prompt is already work in progress; show the spinner while
  // the host accepts it instead of leaving only the raw echo on screen.
  if (liveLine === null && state.pending.length > 0) {
    liveLine = { turnId: 'pending', label: 'working', reasoning: null }
  }
  return {
    rows,
    liveLine,
    pendingRequests: state.requests.filter((request) => request.state === 'pending'),
  }
}
