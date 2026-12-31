import type {
  Capabilities,
  CommandInfo,
  EventType,
  HarnessId,
  LaunchSpec,
  ModelOption,
  PermissionDecision,
  PermissionMode,
  PermissionModeControl,
  PermissionModeResult,
  PermissionRequestParams,
  PromptInput,
  QuestionAnswer,
  QuestionRequestParams,
  SessionCreateParams,
  SessionResumeParams,
} from '../protocol/types'

export interface AdapterEvent {
  type: EventType
  turnId?: string
  data?: Record<string, unknown>
}

export interface SessionContext {
  readonly sessionId: string
  readonly harness: HarnessId
  readonly launch: LaunchSpec
  readonly model: string | undefined
  readonly effort: string | undefined
  readonly permissionMode: PermissionMode | undefined
  readonly options: Record<string, unknown>
  readonly signal: AbortSignal
  emit(event: AdapterEvent): void
  log?(level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, unknown>): void
  requestPermission(params: Omit<PermissionRequestParams, 'sessionId'>): Promise<PermissionDecision>
  requestQuestion(params: Omit<QuestionRequestParams, 'sessionId'>): Promise<QuestionAnswer>
  requestAuth(message: string): Promise<void>
}

export interface AgentSession {
  readonly providerHandle: string | null
  send(input: PromptInput, turnId: string): Promise<void>
  steer?(turnId: string, input: PromptInput): Promise<void>
  cancel(turnId: string): Promise<void>
  compact?(): Promise<void>
  setPermissionMode?(mode: PermissionMode): Promise<PermissionModeResult>
  listCommands?(): Promise<CommandInfo[]>
  stopBackgroundTask?(taskId?: string): Promise<void>
  close(): Promise<void>
}

export interface AgentAdapter {
  readonly harness: HarnessId
  readonly version: string
  readonly permissionModes?: readonly PermissionMode[]
  readonly permissionModeControl?: PermissionModeControl
  capabilities(): Capabilities
  create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession>
  resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession>
  listModels(params: { launch?: LaunchSpec }): Promise<ModelOption[]>
  listCommands?(params: { launch?: LaunchSpec }): Promise<CommandInfo[]>
}

export interface AdapterRegistration {
  adapter: AgentAdapter
}
