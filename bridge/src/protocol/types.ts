export const PROTOCOL_VERSION = 1 as const

export type JsonRpcId = string | number

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: unknown
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: RpcError
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

export type WireMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification

export type HarnessId = 'claude' | 'codex' | 'opencode' | 'pi' | 'antigravity'

export type PermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access'

export type PermissionModeControl = 'adapter' | 'host' | 'none'

export interface Capabilities {
  prompt: boolean
  steer: boolean
  cancel: boolean
  permissions: boolean
  questions: boolean
  images: boolean
  models: boolean
  resume: boolean
  usage: boolean
  compaction: boolean
  subagents: boolean
  commands: boolean
  instructions?: boolean
}

export interface AdapterDescription {
  harness: HarnessId
  adapterVersion: string
  capabilities: Capabilities
  permissionModes: PermissionMode[]
  permissionModeControl: PermissionModeControl
}

export interface InitializeParams {
  protocol: number
  logLevel?: 'debug' | 'info' | 'warn' | 'error'
  hostVersion?: string
}

export interface InitializeResult {
  bridgeVersion: string
  protocol: typeof PROTOCOL_VERSION
  adapters: AdapterDescription[]
}

export interface LaunchSpec {
  program?: string
  args?: string[]
  env?: Record<string, string>
  cwd: string
  accountHome?: string
}

export interface SessionCreateParams {
  sessionId: string
  harness: HarnessId
  title?: string
  launch: LaunchSpec
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  /** Operator instructions appended to the harness's own system prompt. */
  instructions?: string
  options?: Record<string, unknown>
}

export interface SessionResumeParams extends SessionCreateParams {
  providerHandle: string
}

export interface PromptInput {
  text: string
  attachments?: string[]
  mentions?: string[]
}

export interface SessionPromptParams {
  sessionId: string
  turnId?: string
  input: PromptInput
}

export interface TurnCancelParams {
  sessionId: string
  turnId: string
}

export interface SessionStopBackgroundTaskParams {
  sessionId: string
  /** Omit to stop every live background task in the session. */
  taskId?: string
}

export interface SetPermissionModeParams {
  sessionId: string
  mode: PermissionMode
}

export interface PermissionModeResult {
  mode: PermissionMode
  applied: boolean
}

export interface SessionCloseParams {
  sessionId: string
}

export interface ModelsListParams {
  harness: HarnessId
  launch?: LaunchSpec
}

export interface ModelOption {
  id: string
  label: string
  efforts?: string[]
  defaultEffort?: string
}

export interface PermissionRequestParams {
  sessionId: string
  requestId: string
  turnId?: string
  title: string
  description?: string
  command?: string
  path?: string
  diff?: string
  severity?: 'normal' | 'warning'
  allowAlways?: boolean
  details?: string
  options?: string[]
}

export interface PermissionDecision {
  decision: 'allow' | 'always' | 'deny'
}

export interface QuestionOption {
  label: string
  description?: string
  recommended?: boolean
}

export interface QuestionRequestParams {
  sessionId: string
  requestId: string
  turnId?: string
  question: string
  description?: string
  options: QuestionOption[]
  multiple?: boolean
  secret?: boolean
  allowOther?: boolean
}

export interface QuestionAnswer {
  answers: string[]
}

export type EventType =
  | 'turn.started'
  | 'turn.completed'
  | 'turn.failed'
  | 'turn.cancelled'
  | 'message.delta'
  | 'message.completed'
  | 'reasoning.delta'
  | 'reasoning.completed'
  | 'tool.started'
  | 'tool.updated'
  | 'tool.completed'
  | 'command.output'
  | 'file.changed'
  | 'plan.updated'
  | 'permission.requested'
  | 'permission.resolved'
  | 'question.requested'
  | 'question.resolved'
  | 'usage.updated'
  | 'session.status'
  | 'session.exited'
  | 'subagent.started'
  | 'subagent.updated'
  | 'subagent.completed'
  | 'background_task.updated'
  | 'context.compacting'
  | 'context.compacted'
  | 'context.compact_failed'
  | 'log'

export interface BridgeEvent {
  sessionId: string
  seq: number
  turnId?: string
  itemId?: string
  status?: 'running' | 'completed' | 'failed' | 'cancelled'
  title?: string
  type: EventType
  data?: Record<string, unknown>
}

export interface CommandInfo {
  name: string
  description?: string
  kind: 'command' | 'skill'
  /** How the agent invokes the command with arguments, e.g. `<objective>`. */
  argumentHint?: string
  /** Alternate names that resolve to this command. */
  aliases?: string[]
  /** True when the command ships with the agent rather than a user or project. */
  builtin?: boolean
  /** Skill file the agent reported, when it reports one. */
  path?: string
  /** Agent-reported skill scope (repo, home, bundled, plugin). */
  scope?: string
}

export interface CommandsListParams {
  harness: HarnessId
  sessionId?: string
  launch?: LaunchSpec
}

export interface CommandsListResult {
  commands: CommandInfo[]
}

export interface EventNotificationParams extends BridgeEvent {}

export interface SessionCreatedResult {
  sessionId: string
  providerHandle?: string
  capabilities: Capabilities
}

export interface PromptAcceptedResult {
  turnId: string
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
