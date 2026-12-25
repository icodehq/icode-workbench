/* Generated from bridge/protocol/v1/bridge.schema.json. Do not edit. */

/**
 * Host-internal JSON-RPC protocol between icodelet and icode-bridge.
 */
export type ICodeBridgeProtocolV1 =
  | Request
  | Response
  | Notification
  | InitializeParams
  | InitializeResult
  | Capabilities
  | AdapterDescription
  | LaunchSpec
  | SessionCreateParams
  | SessionResumeParams
  | PromptInput
  | SessionPromptParams
  | TurnCancelParams
  | SetPermissionModeParams
  | PermissionModeResult
  | SessionCloseParams
  | ModelsListParams
  | PermissionRequestParams
  | QuestionRequestParams
  | BridgeEvent
  | ErrorCode
  | CommandInfo
  | CommandsListParams
  | CommandsListResult
export type PermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access'
export type PermissionModeControl = 'adapter' | 'host' | 'none'
export type SessionResumeParams = SessionCreateParams & {
  providerHandle: string
  [k: string]: unknown
}
export type ErrorCode =
  | 'invalid_request'
  | 'unsupported_protocol'
  | 'unsupported_harness'
  | 'unsupported_capability'
  | 'session_not_found'
  | 'session_exists'
  | 'turn_not_found'
  | 'provider_exit'
  | 'provider_auth'
  | 'provider_version'
  | 'cancelled'
  | 'bridge_shutting_down'

export interface Request {
  jsonrpc: '2.0'
  id: string | number
  method: string
  params?: unknown
  [k: string]: unknown
}
export interface Response {
  jsonrpc: '2.0'
  id: string | number
  result?: unknown
  error?: RpcError
  [k: string]: unknown
}
export interface RpcError {
  code: number
  message: string
  data?: unknown
  [k: string]: unknown
}
export interface Notification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
  [k: string]: unknown
}
export interface InitializeParams {
  protocol: 1
  logLevel?: 'debug' | 'info' | 'warn' | 'error'
  hostVersion?: string
  [k: string]: unknown
}
export interface InitializeResult {
  bridgeVersion: string
  protocol: 1
  adapters: AdapterDescription[]
  [k: string]: unknown
}
export interface AdapterDescription {
  harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'antigravity'
  adapterVersion: string
  capabilities: Capabilities
  permissionModes: PermissionMode[]
  permissionModeControl: PermissionModeControl
  [k: string]: unknown
}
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
  [k: string]: unknown
}
export interface LaunchSpec {
  program?: string
  args?: string[]
  env?: {
    [k: string]: string
  }
  cwd: string
  accountHome?: string
  [k: string]: unknown
}
export interface SessionCreateParams {
  sessionId: string
  harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'antigravity'
  title?: string
  launch: LaunchSpec
  model?: string
  effort?: string
  permissionMode?: PermissionMode
  options?: {
    [k: string]: unknown
  }
  instructions?: string
  [k: string]: unknown
}
export interface PromptInput {
  text: string
  attachments?: string[]
  mentions?: string[]
  [k: string]: unknown
}
export interface SessionPromptParams {
  sessionId: string
  turnId?: string
  input: PromptInput
  [k: string]: unknown
}
export interface TurnCancelParams {
  sessionId: string
  turnId: string
  [k: string]: unknown
}
export interface SetPermissionModeParams {
  sessionId: string
  mode: PermissionMode
  [k: string]: unknown
}
export interface PermissionModeResult {
  mode: PermissionMode
  applied: boolean
  [k: string]: unknown
}
export interface SessionCloseParams {
  sessionId: string
  [k: string]: unknown
}
export interface ModelsListParams {
  harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'antigravity'
  launch?: LaunchSpec
  [k: string]: unknown
}
export interface PermissionRequestParams {
  sessionId: string
  requestId: string
  turnId?: string
  title: string
  description?: string
  command?: string
  options?: string[]
  path?: string
  diff?: string
  severity?: 'normal' | 'warning'
  allowAlways?: boolean
  details?: string
  [k: string]: unknown
}
export interface QuestionRequestParams {
  sessionId: string
  requestId: string
  turnId?: string
  question: string
  description?: string
  options: {
    label: string
    description?: string
    recommended?: boolean
    [k: string]: unknown
  }[]
  multiple?: boolean
  secret?: boolean
  allowOther?: boolean
  [k: string]: unknown
}
export interface BridgeEvent {
  sessionId: string
  seq: number
  turnId?: string
  type: string
  data?: unknown
  itemId?: string
  status?: 'running' | 'completed' | 'failed' | 'cancelled'
  title?: string
  [k: string]: unknown
}
export interface CommandInfo {
  name: string
  description?: string
  kind: 'command' | 'skill'
  argumentHint?: string
  aliases?: string[]
  builtin?: boolean
  path?: string
  scope?: string
  [k: string]: unknown
}
export interface CommandsListParams {
  harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'antigravity'
  launch?: LaunchSpec
  [k: string]: unknown
}
export interface CommandsListResult {
  commands: CommandInfo[]
  [k: string]: unknown
}

