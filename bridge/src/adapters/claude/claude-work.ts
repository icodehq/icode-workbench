import type { AdapterEvent } from '../types'
import { claudeToolResultForBlock, fileChangesFromClaudeToolResult } from './edit-result'

export type ClaudeTaskKind = 'agent' | 'workflow' | 'command' | 'monitor' | 'unknown'
export type ClaudeTaskState =
  | 'working'
  | 'monitoring'
  | 'waiting'
  | 'blocked'
  | 'done'
  | 'idle'
  | 'unverifiable'
export type ClaudeSubagentState =
  | 'working'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'idle'
  | 'unverifiable'

export interface ClaudeBackgroundTaskSnapshot {
  id: string
  taskId: string
  runId?: string | undefined
  kind: ClaudeTaskKind
  label: string
  description?: string | undefined
  state: ClaudeTaskState
  startedAt?: number | undefined
  settledAt?: number | undefined
  totalTokens?: number | undefined
  durationMs?: number | undefined
  outputFile?: string | undefined
  summary?: string | undefined
  error?: string | undefined
  parentTaskId?: string | undefined
  toolUseId?: string | undefined
  agentId?: string | undefined
  backgrounded: boolean
  ambient?: boolean | undefined
  skipTranscript?: boolean | undefined
}

export interface ClaudeSubagentSnapshot {
  id: string
  runId?: string | undefined
  groupId: string
  parentId?: string | undefined
  label: string
  agentType?: string | undefined
  model?: string | undefined
  effort?: string | undefined
  state: ClaudeSubagentState
  startedAt?: number | undefined
  settledAt?: number | undefined
  totalTokens?: number | undefined
  prompt?: string | undefined
  operation?: { toolName: string; input?: string } | undefined
  lastMessage?: string | undefined
  backgrounded?: boolean | undefined
  taskId?: string | undefined
}

interface ToolOrigin {
  turnId: string
  ownerAgentId: string | null
  name: string
  input: any
}

interface TaskRecord {
  id: string
  taskId: string
  runId?: string | undefined
  toolUseId?: string | undefined
  parentTaskId?: string | undefined
  kind: ClaudeTaskKind
  label: string
  description?: string | undefined
  state: ClaudeTaskState
  startedAt?: number | undefined
  settledAt?: number | undefined
  totalTokens?: number | undefined
  durationMs?: number | undefined
  outputFile?: string | undefined
  summary?: string | undefined
  error?: string | undefined
  backgrounded: boolean
  ambient?: boolean | undefined
  skipTranscript?: boolean | undefined
  turnId: string
  agentId?: string | undefined
  observedTask: boolean
}

interface SubagentRecord {
  id: string
  runId?: string | undefined
  groupId: string
  parentId?: string | undefined
  parentTaskId?: string | undefined
  label: string
  agentType?: string | undefined
  model?: string | undefined
  effort?: string | undefined
  state: ClaudeSubagentState
  startedAt?: number | undefined
  settledAt?: number | undefined
  reportedTokens?: number | undefined
  computedTokens?: number | undefined
  prompt?: string | undefined
  operation?: { toolName: string; input?: string } | undefined
  activeOperationToolId?: string | undefined
  lastMessage?: string | undefined
  backgrounded?: boolean | undefined
  taskId?: string | undefined
  turnId: string
  observedTask: boolean
}

interface StreamState {
  sawTextDelta: boolean
  sawThinkingDelta: boolean
  thinkingOpen: boolean
  thinkingText: string
  messageSequence: number
}

const TERMINAL_TASK_STATES = new Set<ClaudeTaskState>([
  'blocked', 'done', 'idle', 'unverifiable',
])

const MAX_TEXT = 2048
const MAX_INPUT = 240

function record(value: unknown): Record<string, any> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, any>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function bounded(value: string, max = MAX_TEXT): string {
  const trimmed = value.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

export function classifyClaudeTaskKind(taskType: unknown): ClaudeTaskKind {
  const value = text(taskType).toLowerCase()
  if (['local_agent', 'local_subagent', 'subagent', 'teammate'].includes(value)) return 'agent'
  if (value === 'local_workflow' || value === 'workflow') return 'workflow'
  if (['local_bash', 'shell', 'background_shell', 'bash'].includes(value)) return 'command'
  if (value === 'monitor') return 'monitor'
  return 'unknown'
}

function liveTaskState(status: unknown): ClaudeTaskState | null {
  const value = text(status).toLowerCase()
  if (['pending', 'running', 'paused', 'in_progress', 'active'].includes(value)) return 'working'
  if (['monitoring'].includes(value)) return 'monitoring'
  if (['waiting', 'needs_input', 'input_required'].includes(value)) return 'waiting'
  return null
}

function terminalTaskState(status: unknown): ClaudeTaskState | null {
  const value = text(status).toLowerCase()
  if (['completed', 'complete', 'success', 'succeeded', 'done'].includes(value)) return 'done'
  if (['failed', 'error', 'blocked'].includes(value)) return 'blocked'
  if (['killed', 'stopped', 'stopping', 'cancelled', 'canceled', 'idle'].includes(value)) return 'idle'
  return null
}

function subagentStateFromTask(state: ClaudeTaskState): ClaudeSubagentState {
  switch (state) {
    case 'working':
    case 'monitoring':
    case 'waiting':
      return 'working'
    case 'blocked':
      return 'failed'
    case 'done':
      return 'completed'
    case 'idle':
      return 'stopped'
    case 'unverifiable':
      return 'unverifiable'
  }
}

function isTerminalSubagent(state: ClaudeSubagentState): boolean {
  return state !== 'working'
}

function isSubagentToolName(name: string): boolean {
  return /^(task|agent)$/i.test(name.trim())
}

function summarizeInput(input: unknown): string | undefined {
  if (typeof input === 'string') {
    const value = bounded(input, MAX_INPUT)
    return value === '' ? undefined : value
  }
  const object = record(input)
  if (object === null) return undefined
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'text']) {
    if (typeof object[key] === 'string' && object[key].trim() !== '') {
      return bounded(object[key], MAX_INPUT)
    }
  }
  return undefined
}

function subagentLabelFromToolInput(input: unknown, fallback: string): { label: string; prompt?: string; agentType?: string } {
  const object = record(input)
  const description = object ? text(object['description']).trim() : ''
  const prompt = object ? text(object['prompt']).trim() : ''
  const agentType = object
    ? (text(object['subagent_type']).trim() || text(object['agent_type']).trim())
    : ''
  const label = bounded(description || prompt || agentType || fallback, 160) || fallback
  return {
    label,
    ...(prompt !== '' || description !== '' ? { prompt: bounded(prompt || description, MAX_TEXT) } : {}),
    ...(agentType !== '' ? { agentType } : {}),
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((entry) => {
        const block = record(entry)
        if (block === null) return typeof entry === 'string' ? entry : ''
        if (block['type'] === 'text' && typeof block['text'] === 'string') return block['text']
        if (typeof block['content'] === 'string') return block['content']
        return ''
      })
      .filter((part) => part !== '')
      .join('\n')
  }
  if (content === undefined || content === null) return ''
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

export class ClaudeWork {
  private readonly emit: (event: AdapterEvent) => void
  private readonly now: () => number
  private currentTurnId: string | null = null
  private lastTurnId: string | null = null
  private readonly tasks = new Map<string, TaskRecord>()
  private readonly latestTaskByTaskId = new Map<string, TaskRecord>()
  private readonly taskRunCounts = new Map<string, number>()
  private readonly subagents = new Map<string, SubagentRecord>()
  private readonly taskToAgent = new Map<string, string>()
  private readonly toolOrigins = new Map<string, ToolOrigin>()
  private readonly childStreams = new Map<string, StreamState>()
  private readonly thinkingSequence = new Map<string, number>()

  constructor(emit: (event: AdapterEvent) => void, now: () => number = () => Date.now()) {
    this.emit = emit
    this.now = now
  }

  noteTurn(turnId: string | null): void {
    this.currentTurnId = turnId
    if (turnId !== null && turnId !== '') this.lastTurnId = turnId
  }

  currentTurn(): string | null {
    return this.currentTurnId
  }

  reset(): void {
    this.tasks.clear()
    this.latestTaskByTaskId.clear()
    this.taskRunCounts.clear()
    this.subagents.clear()
    this.taskToAgent.clear()
    this.toolOrigins.clear()
    this.childStreams.clear()
    this.thinkingSequence.clear()
  }

  liveTaskIds(): string[] {
    const ids: string[] = []
    for (const task of this.tasks.values()) {
      if (!TERMINAL_TASK_STATES.has(task.state) && task.taskId !== '') ids.push(task.taskId)
    }
    return [...new Set(ids)]
  }

  private send(type: AdapterEvent['type'], turnId: string | undefined, data: Record<string, unknown>): void {
    this.emit({
      type,
      ...(turnId === undefined || turnId === '' ? {} : { turnId }),
      data,
    })
  }

  /** Record a tool_use in the main conversation, and provision a subagent row for Task/Agent calls. */
  observeMainToolUse(turnId: string, block: Record<string, any>): void {
    const toolUseId = text(block['id'])
    if (toolUseId === '') return
    const name = text(block['name']) || 'Tool'
    const input = block['input']
    this.noteTurn(turnId === '' ? null : turnId)
    this.recordToolOrigin(toolUseId, turnId, null, name, input)
    if (!isSubagentToolName(name)) return
    if (this.subagents.has(toolUseId)) return
    const parts = subagentLabelFromToolInput(input, name)
    const agent: SubagentRecord = {
      id: toolUseId,
      groupId: turnId !== '' ? turnId : (this.lastTurnId ?? 'turn'),
      label: parts.label,
      ...(parts.agentType === undefined ? {} : { agentType: parts.agentType }),
      ...(parts.prompt === undefined ? {} : { prompt: parts.prompt }),
      state: 'working',
      startedAt: this.now(),
      turnId: turnId !== '' ? turnId : (this.lastTurnId ?? ''),
      observedTask: false,
    }
    this.subagents.set(toolUseId, agent)
    this.emitSubagent(agent)
  }

  observeMainToolResult(turnId: string, toolUseId: string, content: unknown, isError: boolean): void {
    const origin = this.toolOrigins.get(toolUseId)
    if (origin !== undefined && origin.ownerAgentId !== null) return
    const agent = this.subagents.get(toolUseId)
    if (agent === undefined) return
    if (agent.observedTask) {
      const taskId = agent.taskId
      const task = taskId === undefined ? undefined : this.latestTaskByTaskId.get(taskId)
      if (task !== undefined && task.backgrounded) return
    }
    if (!isTerminalSubagent(agent.state)) {
      const result = resultText(content)
      this.settleSubagent(
        agent,
        isError ? 'failed' : 'completed',
        result !== '' ? bounded(result, MAX_TEXT) : undefined,
      )
      if (agent.taskId !== undefined) {
        const task = this.latestTaskByTaskId.get(agent.taskId)
        if (task !== undefined) {
          this.settleTaskRecord(task, isError ? 'blocked' : 'done', result || undefined)
        }
      }
      this.emitSubagent(agent)
    }
    this.noteTurn(turnId === '' ? null : turnId)
  }

  /** Route a message emitted inside a subagent conversation (parent_tool_use_id set). */
  observeChildMessage(message: Record<string, any>, parentToolUseId: string, currentTurnId: string | null): void {
    const agentId = parentToolUseId
    const origin = this.toolOrigins.get(parentToolUseId)
    const agent = this.ensureChildAgent(agentId, origin, currentTurnId)
    if (message.type === 'stream_event') {
      this.observeChildStream(agent, record(message.event))
      return
    }
    if (message.type === 'assistant') {
      this.observeChildAssistant(agent, message)
      return
    }
    if (message.type === 'user') {
      this.observeChildUser(agent, message)
    }
  }

  /** Consume Claude's background task frames. Returns true when the frame was a task frame. */
  observeSystem(message: Record<string, any>): boolean {
    if (message.type !== 'system') return false
    const subtype = text(message.subtype)
    if (subtype === 'background_tasks_changed') {
      this.reconcileTaskRoster(Array.isArray(message.tasks) ? message.tasks : [])
      return true
    }
    if (subtype === 'task_started') {
      this.observeTaskStarted(message)
      return true
    }
    if (subtype === 'task_progress') {
      this.observeTaskProgress(message)
      return true
    }
    if (subtype === 'task_updated') {
      this.observeTaskUpdated(message)
      return true
    }
    if (subtype === 'task_notification') {
      this.observeTaskNotification(message)
      return true
    }
    return false
  }

  private ensureChildAgent(
    agentId: string,
    origin: ToolOrigin | undefined,
    currentTurnId: string | null,
  ): SubagentRecord {
    const existing = this.subagents.get(agentId)
    if (existing !== undefined) return existing
    const fallbackTurn = origin?.turnId || currentTurnId || this.lastTurnId || ''
    const toolInput = origin?.input
    const parts = subagentLabelFromToolInput(
      toolInput,
      origin?.name ?? 'Subagent',
    )
    const parentId = origin?.ownerAgentId ?? undefined
    const parent = parentId === undefined ? undefined : this.subagents.get(parentId)
    const groupId = parent?.groupId || (fallbackTurn !== '' ? fallbackTurn : 'turn')
    const agent: SubagentRecord = {
      id: agentId,
      groupId,
      ...(parentId === undefined ? {} : { parentId }),
      label: parts.label,
      ...(parts.agentType === undefined ? {} : { agentType: parts.agentType }),
      ...(parts.prompt === undefined ? {} : { prompt: parts.prompt }),
      state: 'working',
      startedAt: this.now(),
      turnId: fallbackTurn,
      observedTask: false,
    }
    this.subagents.set(agentId, agent)
    this.emitSubagent(agent)
    return agent
  }

  private childStream(agentId: string): StreamState {
    let state = this.childStreams.get(agentId)
    if (state === undefined) {
      state = {
        sawTextDelta: false,
        sawThinkingDelta: false,
        thinkingOpen: false,
        thinkingText: '',
        messageSequence: 0,
      }
      this.childStreams.set(agentId, state)
    }
    return state
  }

  private observeChildStream(agent: SubagentRecord, event: Record<string, any> | null): void {
    if (event === null) return
    const stream = this.childStream(agent.id)
    if (event.type === 'content_block_start') {
      const block = record(event.content_block)
      if (block?.['type'] === 'thinking') {
        stream.thinkingOpen = true
        stream.thinkingText = ''
      }
      return
    }
    if (event.type === 'content_block_stop') {
      if (stream.thinkingOpen) {
        stream.thinkingOpen = false
        this.emitChildReasoningCompleted(agent, stream.thinkingText)
        stream.thinkingText = ''
      }
      return
    }
    if (event.type !== 'content_block_delta') return
    const delta = record(event.delta)
    if (delta === null) return
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      stream.sawTextDelta = true
      this.send('message.delta', agent.turnId, { text: delta.text, agentId: agent.id })
      return
    }
    if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      stream.sawThinkingDelta = true
      if (!stream.thinkingOpen) {
        stream.thinkingOpen = true
        stream.thinkingText = ''
      }
      stream.thinkingText += delta.thinking
      this.send('reasoning.delta', agent.turnId, { text: delta.thinking, agentId: agent.id })
    }
  }

  private emitChildReasoningCompleted(agent: SubagentRecord, value: string): void {
    if (value.trim() === '') return
    const seq = (this.thinkingSequence.get(agent.id) ?? 0) + 1
    this.thinkingSequence.set(agent.id, seq)
    this.send('reasoning.completed', agent.turnId, {
      reasoningId: `subagent-reasoning:${agent.id}:${String(seq)}`,
      text: value,
      agentId: agent.id,
    })
  }

  private observeChildAssistant(agent: SubagentRecord, message: Record<string, any>): void {
    const body = record(message.message)
    const model = body ? text(body['model']) : ''
    if (model !== '' && agent.model !== model) {
      agent.model = model
      this.emitSubagent(agent)
    }
    const usage = body ? record(body['usage']) : null
    if (usage !== null) {
      const input = numberValue(usage['input_tokens']) ?? 0
      const output = numberValue(usage['output_tokens']) ?? 0
      if (input + output > 0) {
        agent.computedTokens = (agent.computedTokens ?? 0) + input + output
        this.emitSubagent(agent)
      }
    }
    const content = body?.['content']
    const stream = this.childStream(agent.id)
    if (typeof content === 'string') {
      if (content !== '') this.emitChildMessage(agent, message, content)
      stream.sawThinkingDelta = false
      return
    }
    if (!Array.isArray(content)) return
    const texts: string[] = []
    for (const entry of content) {
      const block = record(entry)
      if (block === null) continue
      if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'] !== '') {
        texts.push(block['text'])
      } else if (block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
        if (!stream.sawThinkingDelta && block['thinking'].trim() !== '') {
          this.emitChildReasoningCompleted(agent, block['thinking'])
        }
      } else if (block['type'] === 'tool_use') {
        this.observeChildToolUse(agent, block)
      }
    }
    if (texts.length > 0) this.emitChildMessage(agent, message, texts.join(''))
    stream.sawTextDelta = false
    stream.sawThinkingDelta = false
  }

  private emitChildMessage(agent: SubagentRecord, message: Record<string, any>, value: string): void {
    const stream = this.childStream(agent.id)
    stream.messageSequence += 1
    const messageId = `subagent:${agent.id}:${text(message.uuid) || String(stream.messageSequence)}`
    const boundedMessage = bounded(value, MAX_TEXT)
    if (boundedMessage !== '' && agent.lastMessage !== boundedMessage) {
      agent.lastMessage = boundedMessage
      this.emitSubagent(agent)
    }
    this.send('message.completed', agent.turnId, { messageId, text: value, agentId: agent.id })
  }

  private observeChildToolUse(agent: SubagentRecord, block: Record<string, any>): void {
    const toolUseId = text(block['id'])
    if (toolUseId === '') return
    const name = text(block['name']) || 'Tool'
    const input = block['input']
    this.recordToolOrigin(toolUseId, agent.turnId, agent.id, name, input)
    const preview = summarizeInput(input)
    const operation = { toolName: name, ...(preview === undefined ? {} : { input: preview }) }
    agent.operation = operation
    agent.activeOperationToolId = toolUseId
    this.emitSubagent(agent)
    this.send('tool.started', agent.turnId, { toolCallId: toolUseId, name, input, agentId: agent.id })
    if (isSubagentToolName(name) && !this.subagents.has(toolUseId)) {
      const parts = subagentLabelFromToolInput(input, name)
      const child: SubagentRecord = {
        id: toolUseId,
        groupId: agent.groupId,
        parentId: agent.id,
        label: parts.label,
        ...(parts.agentType === undefined ? {} : { agentType: parts.agentType }),
        ...(parts.prompt === undefined ? {} : { prompt: parts.prompt }),
        state: 'working',
        startedAt: this.now(),
        turnId: agent.turnId,
        observedTask: false,
      }
      this.subagents.set(toolUseId, child)
      this.emitSubagent(child)
    }
  }

  private observeChildUser(agent: SubagentRecord, message: Record<string, any>): void {
    const body = record(message.message)
    const content = body?.['content']
    if (!Array.isArray(content)) return
    const toolResultCount = content.filter((entry) => record(entry)?.['type'] === 'tool_result').length
    let toolResultIndex = 0
    for (const entry of content) {
      const block = record(entry)
      if (block === null || block['type'] !== 'tool_result') continue
      const resultIndex = toolResultIndex
      toolResultIndex += 1
      const toolUseId = text(block['tool_use_id'])
      if (toolUseId === '') continue
      const origin = this.toolOrigins.get(toolUseId)
      const ownerId = origin?.ownerAgentId ?? agent.id
      const owner = this.subagents.get(ownerId) ?? agent
      const result = resultText(block['content'])
      const isError = block['is_error'] === true
      this.send('tool.completed', owner.turnId, {
        toolCallId: toolUseId,
        isError,
        result,
        agentId: owner.id,
      })
      if (!isError) {
        const structured = claudeToolResultForBlock(message, toolResultCount, resultIndex)
        for (const change of fileChangesFromClaudeToolResult(structured)) {
          this.send('file.changed', owner.turnId, {
            toolCallId: toolUseId,
            ...change,
            agentId: owner.id,
          })
        }
      }
      if (owner.activeOperationToolId === toolUseId || (owner.operation?.toolName !== undefined && origin?.ownerAgentId === owner.id)) {
        // Keep the operation until the next tool starts only while another tool runs.
        if (owner.activeOperationToolId === toolUseId) {
          owner.activeOperationToolId = undefined
          owner.operation = undefined
          this.emitSubagent(owner)
        }
      }
      const child = this.subagents.get(toolUseId)
      if (child !== undefined && !isTerminalSubagent(child.state)) {
        if (!child.observedTask || child.backgrounded !== true) {
          this.settleSubagent(child, isError ? 'failed' : 'completed', result !== '' ? bounded(result) : undefined)
          if (child.taskId !== undefined) {
            const task = this.latestTaskByTaskId.get(child.taskId)
            if (task !== undefined) this.settleTaskRecord(task, isError ? 'blocked' : 'done', result || undefined)
          }
          this.emitSubagent(child)
        }
      }
    }
  }

  private recordToolOrigin(
    toolUseId: string,
    turnId: string,
    ownerAgentId: string | null,
    name: string,
    input: unknown,
  ): void {
    this.toolOrigins.set(toolUseId, { turnId, ownerAgentId, name, input })
  }

  private taskTurnId(toolUseId: string | undefined, parentTaskId: string | undefined): string {
    const origin = toolUseId === undefined ? undefined : this.toolOrigins.get(toolUseId)
    if (origin !== undefined && origin.turnId !== '') return origin.turnId
    if (parentTaskId !== undefined) {
      const parentAgentId = this.taskToAgent.get(parentTaskId) ?? parentTaskId
      const parent = this.subagents.get(parentAgentId)
      if (parent !== undefined && parent.turnId !== '') return parent.turnId
    }
    return this.currentTurnId || this.lastTurnId || ''
  }

  private taskRecordFor(taskId: string, options: { start?: boolean; runId?: string | undefined } = {}): TaskRecord {
    const latest = this.latestTaskByTaskId.get(taskId)
    if (latest !== undefined) {
      if (!options.start || !TERMINAL_TASK_STATES.has(latest.state)) return latest
      if (options.runId !== undefined && latest.runId !== undefined && options.runId === latest.runId) {
        return latest
      }
      if (options.runId === undefined && latest.runId === undefined) return latest
    }
    const count = (this.taskRunCounts.get(taskId) ?? 0) + 1
    this.taskRunCounts.set(taskId, count)
    const id = count === 1 ? taskId : `${taskId}:${options.runId ?? String(count)}`
    const recordValue: TaskRecord = {
      id,
      taskId,
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      kind: 'unknown',
      label: taskId,
      state: 'working',
      backgrounded: false,
      turnId: this.taskTurnId(undefined, undefined),
      observedTask: true,
    }
    this.tasks.set(id, recordValue)
    this.latestTaskByTaskId.set(taskId, recordValue)
    return recordValue
  }

  private observeTaskStarted(frame: Record<string, any>): void {
    const taskId = text(frame.task_id)
    if (taskId === '') return
    const runId = text(frame.run_id) || undefined
    const toolUseId = text(frame.tool_use_id) || undefined
    const task = this.taskRecordFor(taskId, { start: true, runId })
    task.observedTask = true
    const previousKind = task.kind
    const kind = classifyClaudeTaskKind(frame.task_type)
    if (kind !== 'unknown') task.kind = kind
    if (task.kind === 'unknown') {
      // A local_agent/subagent task may omit task_type on older CLIs.
      if (text(frame.subagent_type) !== '') task.kind = 'agent'
    }
    if (task.kind === 'unknown' && previousKind !== 'unknown') task.kind = previousKind
    if (text(frame.workflow_name) !== '') task.label = bounded(text(frame.workflow_name), 160)
    const description = text(frame.description).trim()
    if (description !== '') {
      task.description = bounded(description, 512)
      task.label = bounded(description, 160)
    } else if (task.label === taskId || task.label === '') {
      const typeLabel = text(frame.subagent_type).trim() || text(frame.workflow_name).trim() || taskId
      task.label = bounded(typeLabel, 160)
    }
    if (toolUseId !== undefined) {
      task.toolUseId = toolUseId
      this.taskToAgent.set(taskId, toolUseId)
    }
    const parentTaskId = text(frame.parent_task_id) || undefined
    if (parentTaskId !== undefined) task.parentTaskId = parentTaskId
    if (runId !== undefined) task.runId = runId
    if (task.startedAt === undefined) task.startedAt = this.now()
    if (task.state === 'unverifiable' || TERMINAL_TASK_STATES.has(task.state)) {
      if (task !== this.latestTaskByTaskId.get(taskId) || task.state === 'unverifiable') {
        task.state = 'working'
        task.settledAt = undefined
      }
    } else if (!TERMINAL_TASK_STATES.has(task.state)) {
      task.state = 'working'
    }
    task.backgrounded = frame.is_backgrounded === true || task.backgrounded
    if (frame.ambient === true) task.ambient = true
    if (frame.skip_transcript === true) task.skipTranscript = true
    const parentTurn = this.taskTurnId(toolUseId, task.parentTaskId)
    if (task.turnId === '' || task.turnId === undefined) task.turnId = parentTurn
    if (task.kind === 'agent') {
      const prompt = text(frame.prompt).trim()
      this.syncAgentForTask(task, {
        description,
        subagentType: text(frame.subagent_type).trim() || undefined,
        prompt: prompt !== '' ? bounded(prompt, MAX_TEXT) : undefined,
        parentTaskId: task.parentTaskId,
      })
    }
    this.emitTask(task)
  }

  private observeTaskProgress(frame: Record<string, any>): void {
    const taskId = text(frame.task_id)
    if (taskId === '') return
    const task = this.taskRecordFor(taskId)
    task.observedTask = true
    const usage = record(frame.usage)
    if (usage !== null) {
      const total = numberValue(usage['total_tokens'])
      if (total !== undefined) task.totalTokens = total
      const duration = numberValue(usage['duration_ms'])
      if (duration !== undefined) task.durationMs = duration
    }
    const summary = text(frame.summary).trim()
    if (summary !== '') task.summary = bounded(summary, 512)
    if (text(frame.description).trim() !== '' && task.description === undefined) {
      task.description = bounded(text(frame.description), 512)
    }
    if (text(frame.subagent_type).trim() !== '' && task.kind === 'unknown') {
      task.kind = 'agent'
    }
    if (task.kind === 'agent') {
      this.syncAgentForTask(task, { lastMessage: task.summary })
    }
    this.emitTask(task)
  }

  private observeTaskUpdated(frame: Record<string, any>): void {
    const taskId = text(frame.task_id)
    if (taskId === '') return
    const task = this.taskRecordFor(taskId)
    task.observedTask = true
    const patch = record(frame.patch) ?? {}
    const description = text(patch.description).trim()
    if (description !== '') {
      task.description = bounded(description, 512)
      task.label = bounded(description, 160)
    }
    if (patch.is_backgrounded === true) task.backgrounded = true
    if (typeof patch.error === 'string' && patch.error.trim() !== '') {
      task.error = bounded(patch.error, 1024)
    }
    const live = liveTaskState(patch.status)
    const settled = terminalTaskState(patch.status)
    if (live !== null) {
      task.state = live
      task.settledAt = undefined
    } else if (settled !== null) {
      task.state = settled
      task.settledAt = numberValue(patch.end_time) ?? this.now()
      task.backgrounded = false
    }
    if (task.kind === 'agent') {
      this.syncAgentForTask(task, { description, lastMessage: task.summary })
    }
    this.emitTask(task)
  }

  private observeTaskNotification(frame: Record<string, any>): void {
    const taskId = text(frame.task_id)
    if (taskId === '') return
    const task = this.taskRecordFor(taskId)
    task.observedTask = true
    const toolUseId = text(frame.tool_use_id) || undefined
    if (toolUseId !== undefined && task.toolUseId === undefined) {
      task.toolUseId = toolUseId
      this.taskToAgent.set(taskId, toolUseId)
    }
    const taskType = text(frame.task_type)
    if (taskType !== '' && task.kind === 'unknown') {
      task.kind = classifyClaudeTaskKind(taskType)
    }
    if (task.kind === 'unknown' && (text(frame.reason) === 'unfinished_at_resume')) {
      task.kind = classifyClaudeTaskKind(taskType)
    }
    const summary = text(frame.summary).trim()
    if (summary !== '') task.summary = bounded(summary, 512)
    const outputFile = text(frame.output_file).trim()
    if (outputFile !== '') task.outputFile = bounded(outputFile, 512)
    const usage = record(frame.usage)
    if (usage !== null) {
      const total = numberValue(usage['total_tokens'])
      if (total !== undefined) task.totalTokens = total
      const duration = numberValue(usage['duration_ms'])
      if (duration !== undefined) task.durationMs = duration
    }
    const explicitDuration = numberValue(frame.duration_ms)
    if (explicitDuration !== undefined) task.durationMs = explicitDuration
    if (frame.ambient === true) task.ambient = true
    if (frame.skip_transcript === true) task.skipTranscript = true
    if (task.startedAt === undefined) task.startedAt = this.now()
    const status = text(frame.status).toLowerCase()
    const state = terminalTaskState(status) ?? 'unverifiable'
    task.state = state
    task.settledAt = this.now()
    task.error = state === 'blocked'
      ? bounded(text(frame.error) || summary || 'Background task failed', 1024)
      : task.error
    task.backgrounded = false
    if (task.kind === 'agent') {
      this.syncAgentForTask(task, {
        description: task.description ?? '',
        subagentType: undefined,
        lastMessage: summary !== '' ? bounded(summary, MAX_TEXT) : undefined,
      })
    }
    this.emitTask(task)
  }

  private reconcileTaskRoster(entries: unknown[]): void {
    const listed = new Set<string>()
    for (const entry of entries) {
      const frame = record(entry)
      if (frame === null) continue
      const taskId = text(frame.task_id)
      if (taskId === '') continue
      if (frame.ambient === true) continue
      listed.add(taskId)
      const runId = text(frame.run_id) || undefined
      const existing = this.latestTaskByTaskId.get(taskId)
      const task = existing !== undefined && !TERMINAL_TASK_STATES.has(existing.state)
        ? existing
        : this.taskRecordFor(taskId, { start: existing !== undefined, runId })
      task.observedTask = true
      task.backgrounded = true
      const kind = classifyClaudeTaskKind(frame.task_type)
      if (kind !== 'unknown') task.kind = kind
      if (task.kind === 'unknown' && text(frame.subagent_type).trim() !== '') task.kind = 'agent'
      const description = text(frame.description).trim()
      if (description !== '') {
        task.description = bounded(description, 512)
        task.label = bounded(description, 160)
      }
      const parentTaskId = text(frame.parent_task_id) || undefined
      if (parentTaskId !== undefined) task.parentTaskId = parentTaskId
      if (runId !== undefined) task.runId = runId
      if (task.startedAt === undefined) task.startedAt = this.now()
      if (!TERMINAL_TASK_STATES.has(task.state)) task.state = 'working'
      if (task.turnId === '') task.turnId = this.taskTurnId(task.toolUseId, task.parentTaskId)
      if (task.kind === 'agent') {
        this.syncAgentForTask(task, {
          description,
          subagentType: text(frame.subagent_type).trim() || undefined,
          parentTaskId: task.parentTaskId,
        })
      }
      this.emitTask(task)
    }
    for (const task of this.latestTaskByTaskId.values()) {
      if (!task.backgrounded || terminalTaskState(task.state) !== null) continue
      if (listed.has(task.taskId)) continue
      // The aggregate roster left without a terminal edge: settle conservatively.
      task.state = 'idle'
      task.settledAt = this.now()
      task.backgrounded = false
      if (task.kind === 'agent') {
        this.syncAgentForTask(task, {})
      }
      this.emitTask(task)
    }
  }

  private settleTaskRecord(task: TaskRecord, state: ClaudeTaskState, lastMessage?: string): void {
    if (task.state === state && task.settledAt !== undefined) return
    task.state = state
    task.settledAt = this.now()
    task.backgrounded = false
    if (task.kind === 'agent') {
      this.syncAgentForTask(task, { lastMessage })
    }
    this.emitTask(task)
  }

  private taskSnapshot(task: TaskRecord): ClaudeBackgroundTaskSnapshot {
    return {
      id: task.id,
      taskId: task.taskId,
      ...(task.runId === undefined ? {} : { runId: task.runId }),
      kind: task.kind,
      label: task.label,
      ...(task.description === undefined ? {} : { description: task.description }),
      state: task.state,
      ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
      ...(task.settledAt === undefined ? {} : { settledAt: task.settledAt }),
      ...(task.totalTokens === undefined ? {} : { totalTokens: task.totalTokens }),
      ...(task.durationMs === undefined ? {} : { durationMs: task.durationMs }),
      ...(task.outputFile === undefined ? {} : { outputFile: task.outputFile }),
      ...(task.summary === undefined ? {} : { summary: task.summary }),
      ...(task.error === undefined ? {} : { error: task.error }),
      ...(task.parentTaskId === undefined ? {} : { parentTaskId: task.parentTaskId }),
      ...(task.toolUseId === undefined ? {} : { toolUseId: task.toolUseId }),
      ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
      backgrounded: task.backgrounded,
      ...(task.ambient === true ? { ambient: true } : {}),
      ...(task.skipTranscript === true ? { skipTranscript: true } : {}),
    }
  }

  private emitTask(task: TaskRecord): void {
    this.emit({
      type: 'background_task.updated',
      ...(task.turnId !== '' ? { turnId: task.turnId } : {}),
      data: { ...this.taskSnapshot(task) } as unknown as Record<string, unknown>,
    })
  }

  private subagentSnapshot(agent: SubagentRecord): ClaudeSubagentSnapshot {
    const totalTokens = agent.reportedTokens ?? agent.computedTokens
    return {
      id: agent.id,
      ...(agent.runId === undefined ? {} : { runId: agent.runId }),
      groupId: agent.groupId,
      ...(agent.parentId === undefined ? {} : { parentId: agent.parentId }),
      label: agent.label,
      ...(agent.agentType === undefined ? {} : { agentType: agent.agentType }),
      ...(agent.model === undefined ? {} : { model: agent.model }),
      ...(agent.effort === undefined ? {} : { effort: agent.effort }),
      state: agent.state,
      ...(agent.startedAt === undefined ? {} : { startedAt: agent.startedAt }),
      ...(agent.settledAt === undefined ? {} : { settledAt: agent.settledAt }),
      ...(totalTokens === undefined ? {} : { totalTokens }),
      ...(agent.prompt === undefined ? {} : { prompt: agent.prompt }),
      ...(agent.operation === undefined ? {} : { operation: agent.operation }),
      ...(agent.lastMessage === undefined ? {} : { lastMessage: agent.lastMessage }),
      ...(agent.backgrounded === true ? { backgrounded: true } : {}),
      ...(agent.taskId === undefined ? {} : { taskId: agent.taskId }),
    }
  }

  private emitSubagent(agent: SubagentRecord): void {
    this.emit({
      type: 'subagent.updated',
      ...(agent.turnId !== '' ? { turnId: agent.turnId } : {}),
      data: { ...this.subagentSnapshot(agent) } as unknown as Record<string, unknown>,
    })
  }

  private syncAgentForTask(
    task: TaskRecord,
    options: {
      description?: string | undefined
      subagentType?: string | undefined
      prompt?: string | undefined
      parentTaskId?: string | undefined
      lastMessage?: string | undefined
    },
  ): void {
    let agentId: string | undefined
    if (task.toolUseId !== undefined) {
      agentId = task.toolUseId
    } else {
      agentId = this.taskToAgent.get(task.taskId)
    }
    if (agentId === undefined) {
      agentId = task.taskId
      this.taskToAgent.set(task.taskId, agentId)
    } else {
      this.taskToAgent.set(task.taskId, agentId)
    }
    task.agentId = agentId
    const existing = this.subagents.get(agentId)
    const parentTaskId = options.parentTaskId ?? task.parentTaskId
    let parentId = existing?.parentId
    if (parentTaskId !== undefined) {
      const resolvedParent = this.taskToAgent.get(parentTaskId) ?? parentTaskId
      if (resolvedParent !== agentId) parentId = resolvedParent
    }
    const parentAgent = parentId === undefined ? undefined : this.subagents.get(parentId)
    const description = options.description ?? task.description ?? ''
    const fallbackLabel = options.subagentType || task.label || task.taskId
    const agent: SubagentRecord = existing ?? {
      id: agentId,
      groupId: parentAgent?.groupId || (task.turnId !== '' ? task.turnId : 'turn'),
      ...(parentId === undefined ? {} : { parentId }),
      label: bounded(description || fallbackLabel, 160) || fallbackLabel,
      ...(options.subagentType === undefined ? {} : { agentType: options.subagentType }),
      ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
      state: 'working',
      startedAt: task.startedAt ?? this.now(),
      turnId: task.turnId,
      observedTask: true,
    }
    if (existing !== undefined) {
      if (parentId !== undefined) agent.parentId = parentId
      if (agent.groupId === '' || agent.groupId === 'turn') {
        agent.groupId = parentAgent?.groupId || (task.turnId !== '' ? task.turnId : 'turn')
      }
    }
    if (task.turnId !== '' && agent.turnId === '') agent.turnId = task.turnId
    if (description !== '') agent.label = bounded(description, 160)
    else if (agent.label === agentId || agent.label === task.taskId) {
      agent.label = bounded(fallbackLabel, 160)
    }
    if (options.subagentType !== undefined && options.subagentType !== '') {
      agent.agentType = options.subagentType
    }
    if (options.prompt !== undefined && options.prompt !== '') agent.prompt = options.prompt
    if (task.taskId !== '') agent.taskId = task.taskId
    if (task.runId !== undefined) agent.runId = task.runId
    if (task.backgrounded) agent.backgrounded = true
    if (task.startedAt !== undefined && (agent.startedAt === undefined || task.startedAt < agent.startedAt)) {
      agent.startedAt = task.startedAt
    }
    if (task.totalTokens !== undefined) agent.reportedTokens = task.totalTokens
    if (options.lastMessage !== undefined && options.lastMessage !== '') {
      agent.lastMessage = options.lastMessage
    }
    const nextState = subagentStateFromTask(task.state)
    if (nextState !== 'working' || !isTerminalSubagent(agent.state)) {
      agent.state = nextState
    }
    if (isTerminalSubagent(agent.state) && agent.settledAt === undefined) {
      agent.settledAt = task.settledAt ?? this.now()
    } else if (!isTerminalSubagent(agent.state)) {
      agent.settledAt = undefined
    }
    if (agent.taskId !== undefined) {
      this.subagents.set(agent.id, agent)
      // A parent task that was resolved after its children arrived.
      for (const child of this.subagents.values()) {
        if (child.parentTaskId === task.taskId && child.parentId !== agent.id) {
          child.parentId = agent.id
          child.groupId = agent.groupId
          this.emitSubagent(child)
        }
      }
    } else {
      this.subagents.set(agent.id, agent)
    }
    if (parentTaskId !== undefined) agent.parentTaskId = parentTaskId
    this.emitSubagent(agent)
  }

  private settleSubagent(agent: SubagentRecord, state: ClaudeSubagentState, lastMessage?: string): void {
    if (isTerminalSubagent(agent.state)) return
    agent.state = state
    agent.settledAt = this.now()
    agent.operation = undefined
    agent.activeOperationToolId = undefined
    agent.backgrounded = false
    if (lastMessage !== undefined && lastMessage !== '') agent.lastMessage = lastMessage
  }
}
