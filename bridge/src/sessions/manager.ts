import type { AgentAdapter, AgentSession } from '../adapters/types'
import type { AdapterRegistry } from '../adapters/registry'
import { BridgeError, ErrorCodes } from '../protocol/errors'
import type {
  BridgeEvent,
  CommandInfo,
  HarnessId,
  LaunchSpec,
  ModelOption,
  PermissionMode,
  PermissionModeResult,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../protocol/types'
import type { Logger } from '../process/logs'
import { Session, type HostRequester } from './session'

export class SessionManager {
  private readonly sessions = new Map<string, Session>()
  private readonly registry: AdapterRegistry
  private readonly host: HostRequester
  private readonly logger: Logger
  private readonly emit: (event: BridgeEvent) => void

  constructor(
    registry: AdapterRegistry,
    host: HostRequester,
    logger: Logger,
    emit: (event: BridgeEvent) => void,
  ) {
    this.registry = registry
    this.host = host
    this.logger = logger
    this.emit = emit
  }

  get(sessionId: string): Session {
    const session = this.sessions.get(sessionId)
    if (session === undefined) {
      throw new BridgeError(ErrorCodes.sessionNotFound, `session not found: ${sessionId}`)
    }
    return session
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  async create(params: SessionCreateParams): Promise<Session> {
    this.assertCanCreate(params.sessionId)
    const adapter = this.registry.get(params.harness)
    const session = await Session.create(
      params,
      adapter,
      this.host,
      this.logger,
      this.emit,
    )
    this.sessions.set(params.sessionId, session)
    this.logger.info(`session created ${params.sessionId} (${params.harness})`)
    return session
  }

  async resume(params: SessionResumeParams): Promise<Session> {
    this.assertCanCreate(params.sessionId)
    const adapter = this.registry.get(params.harness)
    const session = await Session.resume(
      params,
      adapter,
      this.host,
      this.logger,
      this.emit,
    )
    this.sessions.set(params.sessionId, session)
    this.logger.info(`session resumed ${params.sessionId} (${params.harness})`)
    return session
  }

  async prompt(
    sessionId: string,
    input: PromptInput,
    turnId?: string,
  ): Promise<{ turnId: string }> {
    return this.get(sessionId).prompt(input, turnId)
  }

  async cancel(sessionId: string, turnId: string): Promise<void> {
    await this.get(sessionId).cancel(turnId)
  }

  async steer(sessionId: string, turnId: string, input: PromptInput): Promise<void> {
    await this.get(sessionId).steer(turnId, input)
  }

  async compact(sessionId: string): Promise<void> {
    await this.get(sessionId).compact()
  }

  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<PermissionModeResult> {
    return this.get(sessionId).setPermissionMode(mode)
  }

  async stopBackgroundTask(sessionId: string, taskId?: string): Promise<void> {
    await this.get(sessionId).stopBackgroundTask(taskId)
  }

  async close(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return
    try {
      await session.close()
    } finally {
      this.sessions.delete(sessionId)
      this.logger.info(`session closed ${sessionId}`)
    }
  }

  async listModels(harness: HarnessId, launch?: LaunchSpec): Promise<ModelOption[]> {
    const adapter: AgentAdapter = this.registry.get(harness)
    return adapter.listModels(launch === undefined ? {} : { launch })
  }

  async listCommands(harness: HarnessId, launch?: LaunchSpec, sessionId?: string): Promise<CommandInfo[]> {
    if (sessionId !== undefined) {
      const session = this.sessions.get(sessionId)
      if (session?.listCommands !== undefined) return session.listCommands()
    }
    const adapter: AgentAdapter = this.registry.get(harness)
    if (adapter.listCommands === undefined) return []
    return adapter.listCommands(launch === undefined ? {} : { launch })
  }

  async shutdown(): Promise<void> {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(sessions.map((session) => session.close().catch(() => undefined)))
  }

  private assertCanCreate(sessionId: string): void {
    if (this.sessions.has(sessionId)) {
      throw new BridgeError(ErrorCodes.sessionExists, `session already exists: ${sessionId}`)
    }
  }
}

export type { AgentSession }
export type { HostRequester } from './session'
