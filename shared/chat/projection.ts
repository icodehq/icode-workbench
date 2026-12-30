import type {
  ChatBackgroundTask,
  ChatRequest,
  ChatSubagent,
  ChatTurn,
} from '@shared/client/types/chat'
import type { BotWorkerStatus } from '@shared/client/types/worker'
import { parseWorkerReportPrompt } from '@shared/bot/worker-report'
import { normalizeWorkerStatus } from '@shared/bot/worker-status'
import {
  deriveEditToolChanges,
  fileChangesFromEventPayload,
  isEditToolName,
  type ChatFileChange,
  type ChatFileChangeKind,
} from './edit-diff'
import { describeChatPath } from './file-path'
import { disambiguateSubagentLabels, formatCompactTokens, normalizeSubagentState } from './subagents'
import type { ChatItemView, ChatTranscriptState, ChatUserAttachment } from './types'

export interface ChatToolRow {
  id: string
  name: string
  title: string
  status: string
  output: string
  diff: string
  /** Raw path reported by the provider (empty for non-path targets). */
  path: string
  /** Present when the visible target is a file path (Read/Write/etc.). */
  displayPath?: string
  outsideWorkspace?: boolean
  /** Normalized absolute path when known. */
  absolutePath?: string
}

export interface ChatWorkThought {
  id: string
  text: string
  title?: string
  durationMs?: number
}

export type ChatWorkEntry =
  | { kind: 'thought'; thought: ChatWorkThought }
  | { kind: 'tool'; tool: ChatToolRow }

export interface ChatReasoningRowData {
  kind: 'reasoning'
  id: string
  text: string
  title?: string
  durationMs?: number
  reasoningKey?: string
}

export interface ChatToolsRowData {
  kind: 'tools'
  id: string
  items: ChatToolRow[]
}

export interface ChatWorkRowData {
  kind: 'work'
  id: string
  entries: ChatWorkEntry[]
}

export type ChatFoldableRow = ChatReasoningRowData | ChatToolsRowData | ChatWorkRowData

export interface ChatMessageActions {
  /** The newest assistant response keeps its controls visible; older ones reveal on hover. */
  latest: boolean
}

export interface ChatBackgroundTaskRowData {
  kind: 'background-task'
  id: string
  task: ChatBackgroundTask
}

export interface ChatWorkerReportRowData {
  kind: 'worker-report'
  id: string
  workerId: string
  title: string
  repo: string
  branch: string
  status: BotWorkerStatus
  waitReason?: string
  error?: string
  durationMs?: number
  filesChanged?: number
  additions?: number
  deletions?: number
  report: string
  timestamp?: number
}

export interface ChatSubagentGroupRowData {
  kind: 'subagent-group'
  id: string
  groupId: string
  parentId?: string
  agents: ChatSubagent[]
}

export interface ChatFileDiff {
  id: string
  /** Raw provider path (absolute when reported that way). */
  path: string
  oldPath?: string
  /** Workspace-relative or shortened display path. */
  displayPath: string
  displayOldPath?: string
  outsideWorkspace?: boolean
  oldPathOutsideWorkspace?: boolean
  /** Normalized absolute path when known. */
  absolutePath?: string
  absoluteOldPath?: string
  changeKind?: ChatFileChangeKind
  diff: string
  additions: number
  deletions: number
}

export interface ChatTurnDiffRowData {
  kind: 'turn-diff'
  id: string
  files: ChatFileDiff[]
  additions: number
  deletions: number
}

export interface ChatCompactionRowData {
  kind: 'compaction'
  id: string
  trigger: string
  title: string
  sizes?: string
}

export interface ChatTurnStatusRowData {
  kind: 'turn-status'
  id: string
  turnId: string
  state: 'working' | 'waiting' | 'compacting'
  waitingKind?: 'permission' | 'question'
  startedAt?: string
}

export type ChatRow =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: ChatUserAttachment[]
      pending?: boolean
      timestamp?: number
    }
  | {
      kind: 'assistant'
      id: string
      text: string
      paceKey?: string
      streaming?: boolean
      timestamp?: number
      actions?: ChatMessageActions
    }
  | ChatReasoningRowData
  | ChatToolsRowData
  | ChatWorkRowData
  | ChatSubagentGroupRowData
  | ChatBackgroundTaskRowData
  | ChatWorkerReportRowData
  | ChatTurnStatusRowData
  | { kind: 'turn-fold'; id: string; rows: ChatFoldableRow[]; durationMs?: number }
  | ChatTurnDiffRowData
  | ChatCompactionRowData
  | {
      kind: 'file'
      id: string
      /** Raw provider path (absolute when reported that way). */
      path: string
      oldPath?: string
      /** Workspace-relative or shortened display path. */
      displayPath: string
      displayOldPath?: string
      outsideWorkspace?: boolean
      oldPathOutsideWorkspace?: boolean
      /** Normalized absolute path when known. */
      absolutePath?: string
      absoluteOldPath?: string
      changeKind?: ChatFileChangeKind
      diff: string
      additions: number
      deletions: number
    }
  | { kind: 'plan'; id: string; text: string; steps: string[] }
  | { kind: 'notice'; id: string; level: 'info' | 'warning' | 'error'; title: string; message?: string; details?: string }
  | { kind: 'receipt'; id: string; title: string; answer: string; by: string; tone?: 'success' | 'error' }

/** The active turn's frontier: the live activity line drawn after the rows. */
export interface ChatLiveLine {
  turnId: string
  label: 'thinking' | 'working' | 'compacting' | 'waiting'
  waitingKind?: 'permission' | 'question'
  startedAt?: string
  reasoning: { text: string; key: string } | null
}

export interface ChatProjection {
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
  pendingRequests: ChatRequest[]
}

export interface ChatScopedProjection {
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
}

export interface ProjectChatOptions {
  /** Absolute workspace root used to shorten file rows to relative paths. */
  workspaceRoot?: string
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function timestampOfIso(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function timestampOfItem(item: ChatItemView): number | undefined {
  if (item.createdAt !== undefined && item.createdAt > 0) return item.createdAt
  return item.updatedAt > 0 ? item.updatedAt : undefined
}

function withMessageActions(row: ChatRow, latest: boolean): ChatRow {
  return row.kind === 'assistant' ? { ...row, actions: { latest } } : row
}

function durationOf(payload: any): number | undefined {
  const value = payload?.durationMs
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function finiteNumberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function compactedRow(item: ChatItemView): ChatCompactionRowData {
  const payload = item.payload ?? {}
  const trigger = textOf(payload.trigger) || 'manual'
  const preTokens = finiteNumberOf(payload.preTokens)
  const postTokens = finiteNumberOf(payload.postTokens)
  const sizes = preTokens !== undefined && postTokens !== undefined
    ? `${formatCompactTokens(preTokens)} → ${formatCompactTokens(postTokens)} tokens`
    : preTokens !== undefined
      ? `${formatCompactTokens(preTokens)} tokens summarized`
      : undefined
  return {
    kind: 'compaction',
    id: item.id,
    trigger,
    title: trigger === 'auto' ? 'Context compacted automatically' : 'Context compacted',
    ...(sizes === undefined ? {} : { sizes }),
  }
}

function isFoldableRow(row: ChatRow): row is ChatFoldableRow {
  return row.kind === 'reasoning' || row.kind === 'tools' || row.kind === 'work'
}

function turnDurationMs(turn: ChatTurn): number | undefined {
  const started = Date.parse(turn.startedAt)
  const ended = turn.endedAt === null || turn.endedAt === undefined ? Number.NaN : Date.parse(turn.endedAt)
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return undefined
  return ended - started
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

function toolIdOf(item: ChatItemView): string {
  const payload = item.payload ?? {}
  return String(payload.toolCallId ?? item.id)
}

interface ToolState extends ChatToolRow {
  input: unknown
}

function toolStates(
  turn: ChatTurn,
  items: ChatItemView[],
  workspaceRoot: string | undefined,
): Map<string, ToolState> {
  const merged = new Map<string, ToolState>()
  for (const item of items) {
    if (!item.kind.startsWith('tool.')) continue
    const toolId = toolIdOf(item)
    const payload = item.payload ?? {}
    const current = merged.get(toolId)
    const input = payload.input ?? current?.input ?? {}
    const name = textOf(payload.name) || current?.name || 'Tool'
    const command = textOf(payload.command) || textOf(input.command)
    const eventPath = textOf(payload.path) || textOf(input.path) || textOf(input.file_path)
    const path = eventPath || current?.path || ''
    const title = textOf(payload.title) || command || eventPath || summarizeToolInput(input) || current?.title || ''
    // Only the visible target that is itself a file path gets path formatting;
    // commands, URLs, queries, and search patterns stay as plain text.
    const pathDisplay = path !== '' && title.trim() === path.trim()
      ? describeChatPath(path, workspaceRoot)
      : null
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
      path,
      ...(pathDisplay === null ? {} : {
        displayPath: pathDisplay.displayPath,
        ...(pathDisplay.outsideWorkspace ? { outsideWorkspace: true } : {}),
        ...(pathDisplay.absolutePath === null ? {} : { absolutePath: pathDisplay.absolutePath }),
      }),
      input,
    })
  }
  return merged
}

function toolRowsFromStates(states: Map<string, ToolState>): ChatToolRow[] {
  return [...states.values()].map((state) => ({
    id: state.id,
    name: state.name,
    title: state.title,
    status: state.status,
    output: state.output,
    diff: state.diff,
    path: state.path,
    ...(state.displayPath === undefined ? {} : { displayPath: state.displayPath }),
    ...(state.outsideWorkspace === true ? { outsideWorkspace: true } : {}),
    ...(state.absolutePath === undefined ? {} : { absolutePath: state.absolutePath }),
  }))
}

interface FileChangeProjection extends ChatFileChange {
  /** Canonical key used to match duplicate events across absolute/relative paths. */
  matchKey: string
  displayPath: string
  displayOldPath?: string
  outsideWorkspace?: boolean
  oldPathOutsideWorkspace?: boolean
  absolutePath?: string
  absoluteOldPath?: string
}

interface EditProjection {
  tools: ChatToolRow[]
  derivedEdits: Map<string, FileChangeProjection[]>
  explicitEditTools: Set<string>
  fileEventChanges: Map<string, FileChangeProjection[]>
  skippedFileEvents: Set<string>
  suppressedToolIds: Set<string>
}

function projectFileChange(
  change: ChatFileChange,
  workspaceRoot: string | undefined,
): FileChangeProjection {
  const display = describeChatPath(change.path, workspaceRoot)
  const oldDisplay = change.oldPath === undefined
    ? null
    : describeChatPath(change.oldPath, workspaceRoot)
  return {
    ...change,
    matchKey: display.matchKey,
    displayPath: display.displayPath,
    ...(display.outsideWorkspace ? { outsideWorkspace: true } : {}),
    ...(display.absolutePath === null ? {} : { absolutePath: display.absolutePath }),
    ...(oldDisplay === null ? {} : {
      displayOldPath: oldDisplay.displayPath,
      ...(oldDisplay.outsideWorkspace ? { oldPathOutsideWorkspace: true } : {}),
      ...(oldDisplay.absolutePath === null ? {} : { absoluteOldPath: oldDisplay.absolutePath }),
    }),
  }
}

function prepareEditProjection(
  turn: ChatTurn,
  items: ChatItemView[],
  workspaceRoot: string | undefined,
): EditProjection {
  const states = toolStates(turn, items, workspaceRoot)
  const derivedEdits = new Map<string, FileChangeProjection[]>()
  for (const state of states.values()) {
    if (state.status !== 'completed' || !isEditToolName(state.name)) continue
    const changes = deriveEditToolChanges(state.name, state.input, { resultText: state.output })
      .map((change) => projectFileChange(change, workspaceRoot))
    if (changes.length > 0) derivedEdits.set(state.id, changes)
  }
  const derivedPaths = new Set<string>()
  for (const changes of derivedEdits.values()) {
    for (const change of changes) derivedPaths.add(change.matchKey)
  }
  const fileEventChanges = new Map<string, FileChangeProjection[]>()
  const explicitEditTools = new Set<string>()
  const skippedFileEvents = new Set<string>()
  for (const item of items) {
    if (item.kind !== 'file.changed') continue
    const payload = item.payload ?? {}
    const changes = fileChangesFromEventPayload(payload)
      .map((change) => projectFileChange(change, workspaceRoot))
    fileEventChanges.set(item.id, changes)
    const toolId = textOf(payload.toolCallId)
    const hasDiff = changes.some((change) => change.diff !== '')
    if (toolId !== '' && changes.length > 0 && hasDiff) explicitEditTools.add(toolId)
    if (toolId !== '' && derivedEdits.has(toolId) && !hasDiff) skippedFileEvents.add(item.id)
    if (
      toolId === '' &&
      !hasDiff &&
      changes.length > 0 &&
      changes.every((change) => derivedPaths.has(change.matchKey))
    ) {
      skippedFileEvents.add(item.id)
    }
  }
  const suppressedToolIds = new Set<string>(derivedEdits.keys())
  for (const toolId of explicitEditTools) suppressedToolIds.add(toolId)
  return {
    tools: toolRowsFromStates(states),
    derivedEdits,
    explicitEditTools,
    fileEventChanges,
    skippedFileEvents,
    suppressedToolIds,
  }
}

function fileRowsFromChanges(idBase: string, changes: FileChangeProjection[]): ChatRow[] {
  return changes.map((change, index): ChatRow => ({
    kind: 'file',
    id: changes.length === 1 ? idBase : `${idBase}:${String(index)}`,
    path: change.path,
    displayPath: change.displayPath,
    ...(change.outsideWorkspace === true ? { outsideWorkspace: true } : {}),
    ...(change.absolutePath === undefined ? {} : { absolutePath: change.absolutePath }),
    ...(change.oldPath === undefined ? {} : { oldPath: change.oldPath }),
    ...(change.displayOldPath === undefined ? {} : { displayOldPath: change.displayOldPath }),
    ...(change.oldPathOutsideWorkspace === true ? { oldPathOutsideWorkspace: true } : {}),
    ...(change.absoluteOldPath === undefined ? {} : { absoluteOldPath: change.absoluteOldPath }),
    changeKind: change.changeKind,
    diff: change.diff,
    additions: change.additions,
    deletions: change.deletions,
  }))
}

function fileRowsFromEventItem(
  item: ChatItemView,
  changes: FileChangeProjection[],
  workspaceRoot: string | undefined,
): ChatRow[] {
  if (changes.length > 0) return fileRowsFromChanges(item.id, changes)
  const payload = item.payload ?? {}
  const rawPath = textOf(payload.path) || textOf(payload.filePath) || 'Changed file'
  const display = describeChatPath(rawPath, workspaceRoot)
  return [{
    kind: 'file',
    id: item.id,
    path: rawPath,
    displayPath: display.displayPath,
    ...(display.outsideWorkspace ? { outsideWorkspace: true } : {}),
    ...(display.absolutePath === null ? {} : { absolutePath: display.absolutePath }),
    diff: textOf(payload.diff),
    additions: Number(payload.additions ?? 0),
    deletions: Number(payload.deletions ?? 0),
  }]
}

function workerEventReceipt(turn: ChatTurn): Extract<ChatRow, { kind: 'receipt' }> {
  let payload: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(turn.prompt)
    if (parsed !== null && typeof parsed === 'object') payload = parsed as Record<string, unknown>
  } catch {
    // A malformed receipt still renders as a generic event.
  }
  const workerTitle = textOf(payload.workerTitle) || textOf(payload.workerId) || 'Worker'
  const actor = textOf(payload.actor)
  let by = actor === 'bot' ? 'Nova' : 'You'
  const kind = textOf(payload.kind)
  let title = 'Worker update'
  let answer = ''
  let tone: 'success' | 'error' = 'success'
  if (kind === 'question_answered') {
    const question = textOf(payload.question)
    const text = textOf(payload.answer)
    title = `Worker question · ${workerTitle}`
    answer = question !== '' && actor === 'bot'
      ? `${question} Nova answered from your task: ${text}`
      : question !== '' && text !== ''
        ? `${question} · ${text}`
        : text || 'Answered'
  } else if (kind === 'permission_decided') {
    const decision = textOf(payload.decision)
    const label = decision === 'allow_once'
      ? 'Allow once'
      : decision === 'allow_session'
        ? 'Allow for session'
        : 'Deny'
    const reason = textOf(payload.reason)
    title = `Worker approval · ${workerTitle}`
    answer = reason !== '' ? `${label} · ${reason}` : label
    by = actor === 'bot' ? 'Nova' : 'You'
    tone = decision === 'deny' ? 'error' : 'success'
  } else if (kind === 'worker_stopped') {
    const requestKind = textOf(payload.requestKind) === 'permission' ? 'approval' : 'question'
    title = `Worker ${requestKind} · ${workerTitle}`
    answer = 'Stopped by you'
    by = 'Cancelled'
    tone = 'error'
  }
  return {
    kind: 'receipt',
    id: 'worker-event:' + turn.turnId,
    title,
    answer,
    by,
    tone,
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

function isActiveTurnState(state: string): boolean {
  return state === 'pending' || state === 'streaming' || state === 'waiting_input'
}

function rollupFileRows(rows: ChatRow[], turnId: string): ChatRow[] {
  const files: ChatFileDiff[] = []
  for (const row of rows) {
    if (row.kind !== 'file') continue
    files.push({
      id: row.id,
      path: row.path,
      displayPath: row.displayPath,
      ...(row.outsideWorkspace === true ? { outsideWorkspace: true } : {}),
      ...(row.absolutePath === undefined ? {} : { absolutePath: row.absolutePath }),
      ...(row.oldPath === undefined ? {} : { oldPath: row.oldPath }),
      ...(row.displayOldPath === undefined ? {} : { displayOldPath: row.displayOldPath }),
      ...(row.oldPathOutsideWorkspace === true ? { oldPathOutsideWorkspace: true } : {}),
      ...(row.absoluteOldPath === undefined ? {} : { absoluteOldPath: row.absoluteOldPath }),
      ...(row.changeKind === undefined ? {} : { changeKind: row.changeKind }),
      diff: row.diff,
      additions: row.additions,
      deletions: row.deletions,
    })
  }
  if (files.length === 0) return rows
  const rollup: ChatTurnDiffRowData = {
    kind: 'turn-diff',
    id: 'turn-diff:' + turnId,
    files,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  }
  const result: ChatRow[] = []
  let placed = false
  for (const row of rows) {
    if (row.kind === 'file') {
      if (!placed) {
        result.push(rollup)
        placed = true
      }
      continue
    }
    result.push(row)
  }
  return result
}

/** Slice a transcript state down to one turn's journal, without changing the
 * row projection rules. Used by surfaces (Group member turns) that show one
 * seat-session turn at a time through the shared rows. */
export function scopedChatStateForTurn(
  state: ChatTranscriptState,
  turnId: string,
  options: { omitPrompt?: boolean } = {},
): ChatTranscriptState | null {
  const turn = state.turns.find((entry) => entry.turnId === turnId)
  if (turn === undefined) return null
  const scopedTurn: ChatTurn = options.omitPrompt === true
    ? { ...turn, prompt: '', attachments: undefined, attachmentRefs: undefined }
    : turn
  const streaming = state.streaming[turnId] === undefined ? {} : { [turnId]: state.streaming[turnId]! }
  const reasoning = state.reasoning[turnId] === undefined ? {} : { [turnId]: state.reasoning[turnId]! }
  const compacting = state.compacting[turnId] === true ? { [turnId]: true } : {}
  return {
    ...state,
    turns: [scopedTurn],
    items: state.items.filter((item) => item.turnId === turnId),
    requests: state.requests.filter((request) => request.turnId === turnId),
    streaming,
    reasoning,
    compacting,
    pending: [],
    queue: [],
    queuePause: null,
    attachments: [],
    hasMore: false,
  }
}

export interface ProjectChatTurnOptions extends ProjectChatOptions {
  omitPrompt?: boolean
}

/** Project one turn of a transcript with the exact shared row/fold/diff logic. */
export function projectChatTurn(
  state: ChatTranscriptState,
  turnId: string,
  options: ProjectChatTurnOptions = {},
): ChatProjection | null {
  const scoped = scopedChatStateForTurn(
    state,
    turnId,
    options.omitPrompt === undefined ? {} : { omitPrompt: options.omitPrompt },
  )
  if (scoped === null) return null
  return projectChat(scoped, options.workspaceRoot === undefined ? {} : { workspaceRoot: options.workspaceRoot })
}

export function projectChat(
  state: ChatTranscriptState,
  options: ProjectChatOptions = {},
): ChatProjection {
  const workspaceRoot = options.workspaceRoot
  const rows: ChatRow[] = []
  let liveLine: ChatLiveLine | null = null
  const turns = state.turns.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const subagentIds = new Set<string>()
  const subagentBuckets = new Map<string, {
    groupId: string
    parentId?: string
    entries: Array<{ agent: ChatSubagent; ordinal: number }>
  }>()
  for (const item of state.items) {
    if (item.agentId !== undefined && item.agentId !== '') continue
    if (item.kind !== 'subagent.updated') continue
    const agent = item.payload as ChatSubagent
    if (agent === null || typeof agent !== 'object' || typeof agent.id !== 'string' || agent.id === '') continue
    subagentIds.add(agent.id)
    const groupId = typeof agent.groupId === 'string' && agent.groupId !== ''
      ? agent.groupId
      : (item.turnId || 'turn')
    const parentId = typeof agent.parentId === 'string' && agent.parentId !== ''
      ? agent.parentId
      : undefined
    const key = `${groupId}\u0000${parentId ?? ''}`
    let bucket = subagentBuckets.get(key)
    if (bucket === undefined) {
      bucket = { groupId, ...(parentId === undefined ? {} : { parentId }), entries: [] }
      subagentBuckets.set(key, bucket)
    }
    bucket.entries.push({ agent, ordinal: item.ordinal })
  }
  const subagentGroupAtOrdinal = new Map<number, ChatSubagentGroupRowData>()
  const unplacedWorkRows: Array<{ ordinal: number; row: ChatRow }> = []
  const placedWorkRows = new Set<string>()
  for (const [key, bucket] of subagentBuckets) {
    bucket.entries.sort((a, b) => a.ordinal - b.ordinal || a.agent.id.localeCompare(b.agent.id))
    const agents = disambiguateSubagentLabels(bucket.entries.map((entry) => entry.agent))
    const row: ChatSubagentGroupRowData = {
      kind: 'subagent-group',
      id: 'subagent-group:' + key.replace('\u0000', ':'),
      groupId: bucket.groupId,
      ...(bucket.parentId === undefined ? {} : { parentId: bucket.parentId }),
      agents,
    }
    const firstOrdinal = bucket.entries[0]!.ordinal
    subagentGroupAtOrdinal.set(firstOrdinal, row)
    unplacedWorkRows.push({ ordinal: firstOrdinal, row })
  }
  const backgroundTaskAtOrdinal = new Map<number, ChatBackgroundTaskRowData>()
  for (const item of state.items) {
    if (item.agentId !== undefined && item.agentId !== '') continue
    if (item.kind !== 'background_task.updated') continue
    const task = item.payload as ChatBackgroundTask
    if (task === null || typeof task !== 'object' || typeof task.id !== 'string' || task.id === '') continue
    if (task.ambient === true || task.skipTranscript === true) continue
    if (task.kind === 'agent' && task.agentId !== undefined && subagentIds.has(task.agentId)) continue
    const row: ChatBackgroundTaskRowData = {
      kind: 'background-task',
      id: 'task:' + task.id,
      task,
    }
    backgroundTaskAtOrdinal.set(item.ordinal, row)
    unplacedWorkRows.push({ ordinal: item.ordinal, row })
  }
  for (const turn of turns) {
    if (turn.origin === 'worker_request') {
      // Coordinator request wakes are private prompts; the pinned request card
      // and the eventual receipt are the visible transcript surfaces.
      continue
    }
    if (turn.origin === 'worker_event') {
      rows.push(workerEventReceipt(turn))
      continue
    }
    const turnRows: ChatRow[] = []
    const attachments = turnAttachments(turn)
    if (turn.origin === 'worker') {
      // Worker report wakes are host-initiated: render a report card instead
      // of a user message, while keeping the Bot's reply as an ordinary turn.
      const parsed = parseWorkerReportPrompt(turn.prompt)
      const timestamp = timestampOfIso(turn.startedAt)
      const fallbackReport = parsed.workerId === '' ? turn.prompt.trim() : ''
      turnRows.push({
        kind: 'worker-report',
        id: 'worker:' + turn.turnId,
        workerId: (turn.originRef !== undefined && turn.originRef !== '')
          ? turn.originRef
          : parsed.workerId,
        title: parsed.title,
        repo: parsed.repo,
        branch: parsed.branch,
        status: normalizeWorkerStatus(parsed.status),
        ...(parsed.waitReason === undefined ? {} : { waitReason: parsed.waitReason }),
        ...(parsed.error === undefined ? {} : { error: parsed.error }),
        ...(parsed.durationMs === undefined ? {} : { durationMs: parsed.durationMs }),
        ...(parsed.filesChanged === undefined ? {} : { filesChanged: parsed.filesChanged }),
        ...(parsed.additions === undefined ? {} : { additions: parsed.additions }),
        ...(parsed.deletions === undefined ? {} : { deletions: parsed.deletions }),
        report: parsed.report !== '' ? parsed.report : fallbackReport,
        ...(timestamp === undefined ? {} : { timestamp }),
      })
    } else if (turn.prompt !== '' || (attachments !== undefined && attachments.length > 0)) {
      const timestamp = timestampOfIso(turn.startedAt)
      turnRows.push({
        kind: 'user',
        id: 'user:' + turn.turnId,
        text: turn.prompt,
        attachments,
        ...(timestamp === undefined ? {} : { timestamp }),
      })
    }
    const activeTurn = isActiveTurnState(turn.state)
    const pendingTurnRequest = state.requests.find(
      (request) => request.state === 'pending' && request.turnId === turn.turnId,
    )
    const compactingTurn = state.compacting?.[turn.turnId] === true
    const waitingTurn = turn.state === 'waiting_input' || pendingTurnRequest !== undefined
    const statusState: ChatTurnStatusRowData['state'] = compactingTurn
      ? 'compacting'
      : waitingTurn
        ? 'waiting'
        : 'working'
    const waitingKind: ChatTurnStatusRowData['waitingKind'] = waitingTurn
      ? (pendingTurnRequest?.kind === 'question' ? 'question' : 'permission')
      : undefined
    if (activeTurn) {
      turnRows.push({
        kind: 'turn-status',
        id: 'turn-status:' + turn.turnId,
        turnId: turn.turnId,
        state: statusState,
        ...(waitingKind === undefined ? {} : { waitingKind }),
        startedAt: turn.startedAt,
      })
    }
    const items = state.items
      .filter((item) => item.turnId === turn.turnId && (item.agentId === undefined || item.agentId === ''))
      .sort((a, b) => a.ordinal - b.ordinal)
    // A Task/Agent call is represented by its subagent group row instead of a
    // duplicate tool row. Landed edit calls become visible diff cards instead.
    const editProjection = prepareEditProjection(turn, items, workspaceRoot)
    const tools = editProjection.tools.filter(
      (tool) => !subagentIds.has(tool.id) && !editProjection.suppressedToolIds.has(tool.id),
    )
    const toolsById = new Map(tools.map((tool) => [tool.id, tool]))
    const seenTools = new Set<string>()
    const emittedEditTools = new Set<string>()
    let workEntries: ChatWorkEntry[] = []
    let sawReasoning = false
    const flushWork = (): void => {
      if (workEntries.length === 0) return
      const entries = workEntries
      workEntries = []
      const toolEntries = entries.filter(
        (entry): entry is Extract<ChatWorkEntry, { kind: 'tool' }> => entry.kind === 'tool',
      )
      const thoughtEntries = entries.filter(
        (entry): entry is Extract<ChatWorkEntry, { kind: 'thought' }> => entry.kind === 'thought',
      )
      if (toolEntries.length === 0 && thoughtEntries.length === 1) {
        const thought = thoughtEntries[0]!.thought
        turnRows.push({
          kind: 'reasoning',
          id: thought.id,
          ...(thought.durationMs !== undefined ? { durationMs: thought.durationMs } : {}),
          text: thought.text,
          // The live line keys its thought by turn; the first settled block
          // keeps that key so an opened thought stays open.
          ...(sawReasoning ? {} : { reasoningKey: 'reasoning:' + turn.turnId }),
        })
        sawReasoning = true
        return
      }
      if (thoughtEntries.length === 0 && toolEntries.length > 0) {
        const first = toolEntries[0]!.tool
        turnRows.push({
          kind: 'tools',
          id: `tools:${turn.turnId}:${first.id}`,
          items: toolEntries.map((entry) => entry.tool),
        })
        return
      }
      if (thoughtEntries.length > 0) sawReasoning = true
      const first = entries[0]!
      const firstId = first.kind === 'thought' ? first.thought.id : first.tool.id
      turnRows.push({
        kind: 'work',
        id: `work:${turn.turnId}:${first.kind}:${firstId}`,
        entries,
      })
    }
    for (const item of items) {
      if (item.kind === 'subagent.updated' || item.kind === 'background_task.updated') {
        const durable = item.kind === 'subagent.updated'
          ? subagentGroupAtOrdinal.get(item.ordinal)
          : backgroundTaskAtOrdinal.get(item.ordinal)
        if (durable !== undefined && !placedWorkRows.has(durable.id)) {
          flushWork()
          turnRows.push(durable)
          placedWorkRows.add(durable.id)
        }
        continue
      }
      if (item.kind.startsWith('tool.')) {
        const toolId = toolIdOf(item)
        if (editProjection.suppressedToolIds.has(toolId)) {
          if (!editProjection.explicitEditTools.has(toolId) && !emittedEditTools.has(toolId)) {
            const changes = editProjection.derivedEdits.get(toolId)
            if (changes !== undefined) {
              flushWork()
              turnRows.push(...fileRowsFromChanges(`file:${toolId}`, changes))
              emittedEditTools.add(toolId)
            }
          }
          seenTools.add(toolId)
          continue
        }
        if (!seenTools.has(toolId)) {
          seenTools.add(toolId)
          const tool = toolsById.get(toolId)
          if (tool !== undefined) workEntries.push({ kind: 'tool', tool })
        }
        continue
      }
      const payload = item.payload ?? {}
      if (item.kind === 'reasoning.completed' && textOf(payload.text) !== '') {
        // Consecutive thinking and tool activity reads as one collapsible
        // work run, like Orca's work runs, instead of a row per thought.
        const durationMs = durationOf(payload)
        workEntries.push({
          kind: 'thought',
          thought: {
            id: item.id,
            text: textOf(payload.text),
            ...(durationMs !== undefined ? { durationMs } : {}),
          },
        })
      } else if (item.kind === 'message.completed' && textOf(payload.text) !== '') {
        flushWork()
        const timestamp = timestampOfItem(item)
        turnRows.push({
          kind: 'assistant',
          id: item.id,
          text: textOf(payload.text),
          ...(timestamp === undefined ? {} : { timestamp }),
        })
      } else if (item.kind === 'file.changed') {
        if (editProjection.skippedFileEvents.has(item.id)) continue
        flushWork()
        const changes = editProjection.fileEventChanges.get(item.id) ?? []
        turnRows.push(...fileRowsFromEventItem(item, changes, workspaceRoot))
      } else if (item.kind === 'plan.updated') {
        flushWork()
        const steps = Array.isArray(payload.steps) ? payload.steps.map((step: any) => String(step.text ?? step)) : []
        turnRows.push({ kind: 'plan', id: item.id, text: textOf(payload.text), steps })
      } else if (item.kind === 'context.compacted') {
        flushWork()
        turnRows.push(compactedRow(item))
      } else if (item.kind === 'context.compact_failed') {
        flushWork()
        turnRows.push({
          kind: 'notice',
          id: item.id,
          level: 'warning',
          title: 'Context compaction failed',
          message: textOf(payload.error) || 'The conversation could not be compacted.',
        })
      } else if (item.kind === 'auth.required') {
        flushWork()
        turnRows.push({
          kind: 'notice',
          id: item.id,
          level: 'warning',
          title: textOf(payload.title) || 'Sign in to continue',
          message: textOf(payload.message),
        })
      } else if (item.kind === 'log') {
        const text = textOf(payload.text)
        if (text === '' || text.includes('Model metadata')) continue
        flushWork()
        turnRows.push({
          kind: 'notice',
          id: item.id,
          level: 'info',
          title: textOf(payload.stream) ? 'Agent log · ' + textOf(payload.stream) : 'Agent log',
          message: text.slice(0, 800),
        })
      }
    }
    flushWork()
    const live = state.streaming[turn.turnId] ?? ''
    const liveReasoning = state.reasoning[turn.turnId] ?? ''
    if (live !== '') {
      turnRows.push({
        kind: 'assistant',
        id: 'stream:' + turn.turnId,
        text: live,
        paceKey: 'stream:' + turn.turnId,
        streaming: true,
      })
    } else {
      for (let index = turnRows.length - 1; index >= 0; index -= 1) {
        const last = turnRows[index]
        if (last?.kind === 'assistant') {
          // The just-settled message keeps the live row's pacing key so a tail
          // still revealing finishes in place instead of jumping to full text.
          turnRows[index] = { ...last, paceKey: 'stream:' + turn.turnId }
          break
        }
      }
    }
    // A turn accepted by the host is working even before its first settled
    // item arrives; showing the indicator immediately prevents the transcript
    // from looking like the send failed.
    if (activeTurn) {
      liveLine = {
        turnId: turn.turnId,
        label: compactingTurn
          ? 'compacting'
          : waitingTurn
            ? 'waiting'
            : liveReasoning !== ''
              ? 'thinking'
              : 'working',
        ...(waitingKind === undefined ? {} : { waitingKind }),
        startedAt: turn.startedAt,
        reasoning: compactingTurn
          ? null
          : liveReasoning !== ''
            ? { text: liveReasoning, key: 'reasoning:' + turn.turnId }
            : null,
      }
    }
    if (turn.state === 'failed') {
      turnRows.push({
        kind: 'notice',
        id: 'turn-failed:' + turn.turnId,
        level: 'error',
        title: 'Turn failed',
        message: turn.errorMessage || 'The turn failed.',
      })
    } else if (turn.state === 'cancelled') {
      turnRows.push({
        kind: 'notice',
        id: 'turn-cancelled:' + turn.turnId,
        level: 'warning',
        title: 'Turn stopped',
        message: 'You stopped this turn.',
      })
    }
    const settled = !activeTurn
    if (settled) {
      // Settled turns present one diff rollup instead of one card per file.
      const processedRows = rollupFileRows(turnRows, turn.turnId)
      // One action holder per turn: the final assistant response with text.
      for (let index = processedRows.length - 1; index >= 0; index -= 1) {
        const row = processedRows[index]
        if (row?.kind === 'assistant' && row.streaming !== true && row.text.trim() !== '') {
          processedRows[index] = withMessageActions(row, false)
          break
        }
      }
      // Settled turns fold their work runs behind one "Worked for" disclosure,
      // like Orca's turn fold; the answer, failures and receipts stay visible.
      const workRows = processedRows.filter(isFoldableRow)
      if (workRows.length > 0) {
        const durationMs = turnDurationMs(turn)
        const foldRow: ChatRow = {
          kind: 'turn-fold',
          id: 'turn-fold:' + turn.turnId,
          rows: workRows,
          ...(durationMs !== undefined ? { durationMs } : {}),
        }
        let placed = false
        for (const row of processedRows) {
          if (isFoldableRow(row)) {
            if (!placed) {
              rows.push(foldRow)
              placed = true
            }
            continue
          }
          rows.push(row)
        }
      } else {
        rows.push(...processedRows)
      }
    } else {
      rows.push(...turnRows)
    }
  }
  for (const entry of unplacedWorkRows.sort((a, b) => a.ordinal - b.ordinal)) {
    if (!placedWorkRows.has(entry.row.id)) rows.push(entry.row)
  }
  for (const pending of state.pending) {
    rows.push({ kind: 'user', id: 'pending:' + pending.id, text: pending.text, attachments: pending.attachments, pending: true })
  }
  // The newest assistant words own the always-visible controls. A streaming
  // frontier hides its own controls, so earlier answers reveal on hover.
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    if (row?.kind === 'assistant' && row.text.trim() !== '') {
      if (row.actions !== undefined) rows[index] = withMessageActions(row, true)
      break
    }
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


/** Project one subagent's own transcript (no turn fold; work runs stay expandable). */
export function projectSubagentChat(
  state: ChatTranscriptState,
  agentId: string,
  options: ProjectChatOptions = {},
): ChatScopedProjection {
  const workspaceRoot = options.workspaceRoot
  const transcript = state.subagentTranscripts[agentId]
  const items = (transcript?.items ?? []).slice().sort((a, b) => a.ordinal - b.ordinal)
  const agentItem = state.items.find((item) => item.kind === 'subagent.updated'
    && item.payload?.id === agentId)
  const agentPayload = agentItem?.payload as ChatSubagent | undefined
  const agentState = agentItem === undefined ? 'completed' : normalizeSubagentState(String(agentItem.payload?.state ?? ''))
  const working = agentState === 'working'
  const turn: ChatTurn = {
    turnId: 'subagent:' + agentId,
    state: working ? 'streaming' : 'completed',
    prompt: '',
    startedAt: new Date(items[0]?.updatedAt ?? Date.now()).toISOString(),
  }
  const editProjection = prepareEditProjection(turn, items, workspaceRoot)
  const tools = editProjection.tools.filter((tool) => !editProjection.suppressedToolIds.has(tool.id))
  const toolsById = new Map(tools.map((tool) => [tool.id, tool]))
  const seenTools = new Set<string>()
  const emittedEditTools = new Set<string>()
  const rows: ChatRow[] = []
  if (typeof agentPayload?.prompt === 'string' && agentPayload.prompt !== '') {
    const startedAt = typeof agentPayload.startedAt === 'number' && Number.isFinite(agentPayload.startedAt)
      ? agentPayload.startedAt
      : undefined
    rows.push({
      kind: 'user',
      id: 'subagent-prompt:' + agentId,
      text: agentPayload.prompt,
      ...(startedAt === undefined ? {} : { timestamp: startedAt }),
    })
  }
  let workEntries: ChatWorkEntry[] = []
  let sawReasoning = false
  const flushWork = (): void => {
    if (workEntries.length === 0) return
    const entries = workEntries
    workEntries = []
    const toolEntries = entries.filter(
      (entry): entry is Extract<ChatWorkEntry, { kind: 'tool' }> => entry.kind === 'tool',
    )
    const thoughtEntries = entries.filter(
      (entry): entry is Extract<ChatWorkEntry, { kind: 'thought' }> => entry.kind === 'thought',
    )
    if (toolEntries.length === 0 && thoughtEntries.length === 1) {
      const thought = thoughtEntries[0]!.thought
      rows.push({
        kind: 'reasoning',
        id: thought.id,
        ...(thought.durationMs !== undefined ? { durationMs: thought.durationMs } : {}),
        text: thought.text,
        ...(sawReasoning ? {} : { reasoningKey: 'reasoning:' + turn.turnId }),
      })
      sawReasoning = true
      return
    }
    if (thoughtEntries.length === 0 && toolEntries.length > 0) {
      const first = toolEntries[0]!.tool
      rows.push({
        kind: 'tools',
        id: `tools:${turn.turnId}:${first.id}`,
        items: toolEntries.map((entry) => entry.tool),
      })
      return
    }
    if (thoughtEntries.length > 0) sawReasoning = true
    const first = entries[0]!
    const firstId = first.kind === 'thought' ? first.thought.id : first.tool.id
    rows.push({
      kind: 'work',
      id: `work:${turn.turnId}:${first.kind}:${firstId}`,
      entries,
    })
  }
  for (const item of items) {
    if (item.kind.startsWith('tool.')) {
      const toolId = toolIdOf(item)
      if (editProjection.suppressedToolIds.has(toolId)) {
        if (!editProjection.explicitEditTools.has(toolId) && !emittedEditTools.has(toolId)) {
          const changes = editProjection.derivedEdits.get(toolId)
          if (changes !== undefined) {
            flushWork()
            rows.push(...fileRowsFromChanges(`file:${toolId}`, changes))
            emittedEditTools.add(toolId)
          }
        }
        seenTools.add(toolId)
        continue
      }
      if (!seenTools.has(toolId)) {
        seenTools.add(toolId)
        const tool = toolsById.get(toolId)
        if (tool !== undefined) workEntries.push({ kind: 'tool', tool })
      }
      continue
    }
    const payload = item.payload ?? {}
    if (item.kind === 'reasoning.completed' && textOf(payload.text) !== '') {
      const durationMs = durationOf(payload)
      workEntries.push({
        kind: 'thought',
        thought: {
          id: item.id,
          text: textOf(payload.text),
          ...(durationMs !== undefined ? { durationMs } : {}),
        },
      })
    } else if (item.kind === 'message.completed' && textOf(payload.text) !== '') {
      flushWork()
      const timestamp = timestampOfItem(item)
      rows.push({
        kind: 'assistant',
        id: item.id,
        text: textOf(payload.text),
        ...(timestamp === undefined ? {} : { timestamp }),
      })
    } else if (item.kind === 'file.changed') {
      if (editProjection.skippedFileEvents.has(item.id)) continue
      flushWork()
      const changes = editProjection.fileEventChanges.get(item.id) ?? []
      rows.push(...fileRowsFromEventItem(item, changes, workspaceRoot))
    } else if (item.kind === 'plan.updated') {
      flushWork()
      const steps = Array.isArray(payload.steps) ? payload.steps.map((step: any) => String(step.text ?? step)) : []
      rows.push({ kind: 'plan', id: item.id, text: textOf(payload.text), steps })
    } else if (item.kind === 'auth.required') {
      flushWork()
      rows.push({
        kind: 'notice',
        id: item.id,
        level: 'warning',
        title: textOf(payload.title) || 'Sign in to continue',
        message: textOf(payload.message),
      })
    } else if (item.kind === 'log') {
      const value = textOf(payload.text)
      if (value === '' || value.includes('Model metadata')) continue
      flushWork()
      rows.push({
        kind: 'notice',
        id: item.id,
        level: 'info',
        title: textOf(payload.stream) ? 'Agent log · ' + textOf(payload.stream) : 'Agent log',
        message: value.slice(0, 800),
      })
    }
  }
  flushWork()
  const liveReasoning = state.subagentReasoning[agentId] ?? ''
  const liveText = state.subagentStreaming[agentId] ?? ''
  if (liveText !== '') {
    rows.push({
      kind: 'assistant',
      id: 'stream:subagent:' + agentId,
      text: liveText,
      paceKey: 'stream:subagent:' + agentId,
      streaming: true,
    })
  }
  if (!working) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]
      if (row?.kind === 'assistant' && row.streaming !== true && row.text.trim() !== '') {
        rows[index] = withMessageActions(row, true)
        break
      }
    }
  }
  const liveLine: ChatLiveLine | null = working
    ? {
        turnId: 'subagent:' + agentId,
        label: liveReasoning !== '' ? 'thinking' : 'working',
        reasoning: liveReasoning !== ''
          ? { text: liveReasoning, key: 'subagent-reasoning:' + agentId }
          : null,
      }
    : null
  return { rows, liveLine }
}
