import type { ChildProcess } from 'node:child_process'
import { spawnChild, closeChild } from '../../process/child'
import { onLines } from '../../process/lines'
import type { AgentAdapter, AgentSession, SessionContext } from '../types'
import type {
  Capabilities,
  CommandInfo,
  ModelOption,
  PermissionMode,
  PermissionModeResult,
  PromptInput,
  SessionCreateParams,
  SessionResumeParams,
} from '../../protocol/types'

const capabilities: Capabilities = {
  prompt: true,
  steer: true,
  cancel: true,
  permissions: true,
  questions: true,
  images: true,
  models: false,
  resume: true,
  usage: true,
  compaction: false,
  subagents: false,
  commands: true,
}

const permissionModes: readonly PermissionMode[] = ['ask', 'auto', 'full-access']

type CodexMode = (typeof permissionModes)[number]

interface CodexPolicy {
  approvalPolicy: 'on-request' | 'never'
  approvalsReviewer: 'user' | 'auto_review'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
  sandboxPolicy: Record<string, unknown>
}

export class CodexAppServerAdapter implements AgentAdapter {
  readonly harness = 'codex' as const
  readonly version = 'codex-app-server'
  readonly permissionModes = permissionModes
  readonly permissionModeControl = 'adapter' as const

  capabilities(): Capabilities {
    return capabilities
  }

  async create(ctx: SessionContext, params: SessionCreateParams): Promise<AgentSession> {
    return CodexAppServerSession.open(ctx, params)
  }

  async resume(ctx: SessionContext, params: SessionResumeParams): Promise<AgentSession> {
    return CodexAppServerSession.open(ctx, params, params.providerHandle)
  }

  async listModels(): Promise<ModelOption[]> {
    return []
  }
}

interface PendingCall {
  resolve: (value: any) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

class CodexAppServerSession implements AgentSession {
  private readonly ctx: SessionContext
  private readonly child: ChildProcess
  private readonly pending = new Map<number | string, PendingCall>()
  private nextId = 1
  private threadId: string | null = null
  private mode: CodexMode
  private currentTurnId: string | null = null
  private codexTurnId: string | null = null
  private closed = false
  private exitReported = false

  get providerHandle(): string | null {
    return this.threadId
  }

  private constructor(ctx: SessionContext, child: ChildProcess, mode: CodexMode) {
    this.ctx = ctx
    this.child = child
    this.mode = mode
    onLines(child.stdout!, (line) => this.handleLine(line))
    child.on('error', (error) => this.fail(error.message))
    child.on('exit', (code) => this.fail(`Codex app-server exited with code ${code ?? 'unknown'}`))
    child.stderr?.on('data', (chunk: Buffer) => {
      this.ctx.emit({ type: 'log', data: { stream: 'stderr', text: chunk.toString() } })
    })
  }

  static async open(
    ctx: SessionContext,
    params: SessionCreateParams | SessionResumeParams,
    resume?: string,
  ): Promise<CodexAppServerSession> {
    const program = params.launch.program ?? 'codex'
    const args = ['app-server', ...(params.launch.args ?? [])]
    const child = spawnChild(program, args, {
      cwd: params.launch.cwd,
      env: mergeEnv(params.launch.env),
    })
    const mode = normalizeMode(params.permissionMode)
    const session = new CodexAppServerSession(ctx, child, mode)
    try {
      await session.request('initialize', {
        clientInfo: { name: 'icode-bridge', title: 'iCode Bridge', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      }, 30_000)
      session.notify('initialized')
      const policy = policyFor(mode, params.launch.cwd)
      const openParams = {
        cwd: params.launch.cwd,
        ...(params.model === undefined ? {} : { model: params.model }),
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        sandbox: policy.sandbox,
        threadSource: 'user',
      }
      const opened = resume === undefined
        ? await session.request('thread/start', openParams, 60_000)
        : await session.request('thread/resume', {
            threadId: resume,
            ...openParams,
            excludeTurns: true,
          }, 60_000)
      const threadId = opened?.thread?.id
      if (typeof threadId !== 'string' || threadId === '') {
        throw new Error('Codex app-server did not return a thread id')
      }
      session.threadId = threadId
      return session
    } catch (cause) {
      await closeChild(child).catch(() => undefined)
      throw cause
    }
  }

  async listCommands(): Promise<CommandInfo[]> {
    if (this.closed) return []
    const response = await this.request('skills/list', { cwds: [this.ctx.launch.cwd] })
    const entries: unknown[] = Array.isArray(response?.data) ? response.data : []
    const commands = new Map<string, CommandInfo>()
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue
      const skills = (entry as { skills?: unknown }).skills
      if (!Array.isArray(skills)) continue
      for (const skill of skills) {
        if (typeof skill !== 'object' || skill === null) continue
        const value = skill as {
          name?: unknown
          description?: unknown
          enabled?: unknown
          path?: unknown
          scope?: unknown
        }
        if (typeof value.name !== 'string' || value.name === '' || value.enabled === false) continue
        const description = typeof value.description === 'string' ? value.description : undefined
        const path = typeof value.path === 'string' && value.path !== '' ? value.path : undefined
        const scope = typeof value.scope === 'string' && value.scope !== '' ? value.scope : undefined
        // A skill's file is its identity: same-named skills in different scopes stay
        // separate rows instead of collapsing into one.
        commands.set(`${value.name}\u0000${path ?? ''}`, {
          name: value.name,
          ...(description === undefined || description === '' ? {} : { description }),
          kind: 'skill',
          ...(path === undefined ? {} : { path }),
          ...(scope === undefined ? {} : { scope }),
        })
      }
    }
    return [...commands.values()]
  }

  async send(prompt: PromptInput, turnId: string): Promise<void> {
    if (this.closed || this.threadId === null) throw new Error('Codex session is closed')
    this.currentTurnId = turnId
    this.codexTurnId = null
    const policy = policyFor(this.mode, this.ctx.launch.cwd)
    try {
      const input: Array<Record<string, unknown>> = []
      if (prompt.text !== '') {
        input.push({ type: 'text', text: prompt.text, text_elements: [] })
      }
      for (const attachment of prompt.attachments ?? []) {
        input.push({ type: 'localImage', path: attachment })
      }
      const response = await this.request('turn/start', {
        threadId: this.threadId,
        input,
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        sandboxPolicy: policy.sandboxPolicy,
      }, 60_000)
      const id = response?.turn?.id
      if (typeof id === 'string') this.codexTurnId = id
    } catch (cause) {
      this.currentTurnId = null
      this.codexTurnId = null
      throw cause
    }
  }

  async steer(turnId: string, prompt: PromptInput): Promise<void> {
    if (this.closed || this.threadId === null) throw new Error('Codex session is closed')
    if (this.currentTurnId !== turnId || this.codexTurnId === null) {
      throw new Error(`turn ${turnId} is not active`)
    }
    const input: Array<Record<string, unknown>> = [{
      type: 'text',
      text: prompt.text,
      text_elements: [],
    }]
    for (const attachment of prompt.attachments ?? []) {
      input.push({ type: 'localImage', path: attachment })
    }
    await this.request('turn/steer', {
      threadId: this.threadId,
      expectedTurnId: this.codexTurnId,
      input,
    }, 30_000)
  }

  async cancel(turnId: string): Promise<void> {
    if (this.currentTurnId !== turnId) return
    this.ctx.emit({ type: 'turn.cancelled', turnId })
    const codexTurnId = this.codexTurnId
    this.currentTurnId = null
    this.codexTurnId = null
    if (this.threadId !== null && codexTurnId !== null) {
      await this.request('turn/interrupt', {
        threadId: this.threadId,
        turnId: codexTurnId,
      }, 10_000).catch(() => undefined)
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<PermissionModeResult> {
    if (!permissionModes.includes(mode)) {
      throw new Error(`permission mode is not supported by Codex: ${mode}`)
    }
    this.mode = mode as CodexMode
    return { mode: this.mode, applied: this.currentTurnId === null }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Codex session closed'))
      this.pending.delete(id)
    }
    await closeChild(this.child).catch(() => undefined)
  }

  private request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Codex session is closed'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex app-server ${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ id, method, params })
    })
  }

  private notify(method: string, params?: unknown): void {
    if (this.closed) return
    this.write(params === undefined ? { method } : { method, params })
  }

  private respond(id: number | string, result: unknown): void {
    if (this.closed) return
    this.write({ id, result })
  }

  private respondError(id: number | string, code: number, message: string): void {
    if (this.closed) return
    this.write({ id, error: { code, message } })
  }

  private write(record: Record<string, unknown>): void {
    if (this.closed) return
    this.child.stdin?.write(`${JSON.stringify(record)}\n`)
  }

  private handleLine(line: string): void {
    if (line.trim() === '') return
    let record: any
    try {
      record = JSON.parse(line)
    } catch {
      this.ctx.emit({ type: 'log', data: { stream: 'stdout', text: line } })
      return
    }
    if (typeof record?.id !== 'undefined' && typeof record?.method === 'undefined') {
      const pending = this.pending.get(record.id)
      if (pending === undefined) return
      this.pending.delete(record.id)
      clearTimeout(pending.timer)
      if (record.error !== undefined) {
        pending.reject(new Error(String(record.error?.message ?? 'Codex request failed')))
      } else {
        pending.resolve(record.result)
      }
      return
    }
    if (typeof record?.method === 'string') {
      if (typeof record.id !== 'undefined') {
        void this.handleServerRequest(record.id, record.method, record.params ?? {})
      } else {
        this.handleNotification(record.method, record.params ?? {})
      }
    }
  }

  private handleNotification(method: string, params: any): void {
    if (this.currentTurnId === null) return
    const turnId = this.currentTurnId
    if (method === 'turn/started') {
      const id = params?.turn?.id
      if (typeof id === 'string') this.codexTurnId = id
      return
    }
    if (method === 'turn/completed') {
      this.finishTurn(params?.turn)
      return
    }
    if (method === 'item/started') {
      this.handleItem(params?.item, 'started')
      return
    }
    if (method === 'item/completed') {
      this.handleItem(params?.item, 'completed')
      return
    }
    if (method === 'item/agentMessage/delta' && typeof params?.delta === 'string') {
      this.ctx.emit({ type: 'message.delta', turnId, data: { text: params.delta } })
      return
    }
    if (method === 'item/reasoning/textDelta' && typeof params?.delta === 'string') {
      this.ctx.emit({ type: 'reasoning.delta', turnId, data: { text: params.delta } })
      return
    }
    if (method === 'item/reasoning/summaryTextDelta' && typeof params?.delta === 'string') {
      this.ctx.emit({ type: 'reasoning.delta', turnId, data: { text: params.delta } })
      return
    }
    if (method === 'item/commandExecution/outputDelta' && typeof params?.delta === 'string') {
      this.ctx.emit({ type: 'command.output', turnId, data: {
        toolCallId: params.itemId,
        output: params.delta,
      } })
      return
    }
    if (method === 'item/mcpToolCall/progress' && typeof params?.message === 'string') {
      this.ctx.emit({ type: 'tool.updated', turnId, data: {
        toolCallId: params.itemId,
        result: params.message,
      } })
      return
    }
    if (method === 'thread/tokenUsage/updated') {
      this.ctx.emit({ type: 'usage.updated', turnId, data: { usage: params.tokenUsage } })
      return
    }
    if (method === 'turn/plan/updated') {
      this.ctx.emit({ type: 'plan.updated', turnId, data: {
        explanation: params.explanation ?? null,
        items: params.plan ?? [],
      } })
      return
    }
    if (method === 'item/plan/delta' && typeof params?.delta === 'string') {
      // The completed plan item is authoritative; keep streaming out of the durable plan.
      return
    }
    if (method === 'error') {
      this.ctx.emit({ type: 'log', turnId, data: {
        stream: 'codex',
        text: String(params?.error?.message ?? 'Codex error'),
      } })
      return
    }
    if (method === 'warning' || method === 'configWarning' || method === 'deprecationNotice') {
      this.ctx.emit({ type: 'log', turnId, data: {
        stream: 'codex',
        text: String(params?.message ?? method),
      } })
    }
  }

  private handleItem(item: any, phase: 'started' | 'completed'): void {
    if (this.currentTurnId === null || item === null || typeof item !== 'object') return
    const turnId = this.currentTurnId
    if (item.type === 'agentMessage') {
      if (phase === 'completed' && typeof item.text === 'string' && item.text !== '') {
        this.ctx.emit({ type: 'message.completed', turnId, data: {
          messageId: item.id,
          text: item.text,
        } })
      }
      return
    }
    if (item.type === 'reasoning') {
      if (phase === 'completed') {
        const text = [...(item.summary ?? []), ...(item.content ?? [])].join('\n')
        if (text !== '') {
          this.ctx.emit({ type: 'reasoning.completed', turnId, data: {
            reasoningId: item.id,
            text,
          } })
        }
      }
      return
    }
    if (item.type === 'commandExecution') {
      if (phase === 'started') {
        this.ctx.emit({ type: 'tool.started', turnId, data: {
          toolCallId: item.id,
          name: 'command',
          input: { command: item.command },
        } })
      } else {
        this.ctx.emit({ type: 'tool.completed', turnId, data: {
          toolCallId: item.id,
          isError: item.status === 'failed' || item.status === 'declined',
          result: item.aggregatedOutput ?? null,
          exitCode: item.exitCode ?? null,
        } })
      }
      return
    }
    if (item.type === 'fileChange') {
      if (phase === 'completed') {
        this.ctx.emit({ type: 'file.changed', turnId, data: {
          toolCallId: item.id,
          status: item.status,
          changes: item.changes ?? [],
        } })
      }
      return
    }
    if (item.type === 'plan') {
      if (phase === 'completed') {
        this.ctx.emit({ type: 'plan.updated', turnId, data: { text: item.text } })
      }
      return
    }
    if (item.type === 'mcpToolCall') {
      if (phase === 'started') {
        this.ctx.emit({ type: 'tool.started', turnId, data: {
          toolCallId: item.id,
          name: `${item.server}.${item.tool}`,
          input: item.arguments ?? null,
        } })
      } else {
        this.ctx.emit({ type: 'tool.completed', turnId, data: {
          toolCallId: item.id,
          isError: item.status === 'failed',
          result: item.result ?? item.error ?? null,
        } })
      }
      return
    }
    if (item.type === 'dynamicToolCall') {
      if (phase === 'started') {
        this.ctx.emit({ type: 'tool.started', turnId, data: {
          toolCallId: item.id,
          name: item.tool,
          input: item.arguments ?? null,
        } })
      } else {
        this.ctx.emit({ type: 'tool.completed', turnId, data: {
          toolCallId: item.id,
          isError: item.success === false,
          result: item.contentItems ?? null,
        } })
      }
    }
  }

  private finishTurn(turn: any): void {
    if (this.currentTurnId === null) return
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.codexTurnId = null
    const status = turn?.status
    if (status === 'completed') {
      this.ctx.emit({ type: 'turn.completed', turnId, data: { stopReason: 'end_turn' } })
      return
    }
    if (status === 'interrupted') {
      this.ctx.emit({ type: 'turn.cancelled', turnId })
      return
    }
    this.ctx.emit({ type: 'turn.failed', turnId, data: {
      reason: String(turn?.error?.message ?? `Codex turn ${String(status ?? 'failed')}`),
    } })
  }

  private async handleServerRequest(id: number | string, method: string, params: any): Promise<void> {
    try {
      if (method === 'currentTime/read') {
        this.respond(id, { currentTimeAt: Math.floor(Date.now() / 1000) })
        return
      }
      if (method === 'item/commandExecution/requestApproval') {
        const decision = await this.ctx.requestPermission({
          requestId: `codex_${String(params.approvalId ?? params.itemId ?? id)}`,
          ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
          title: 'Run command?',
          ...(params.reason ? { description: String(params.reason) } : {}),
          ...(typeof params.command === 'string' ? { command: params.command } : {}),
          options: ['Allow once', 'Always allow', 'Deny'],
        })
        this.respond(id, {
          decision: decision.decision === 'always'
            ? 'acceptForSession'
            : decision.decision === 'allow' ? 'accept' : 'decline',
        })
        return
      }
      if (method === 'item/fileChange/requestApproval') {
        const decision = await this.ctx.requestPermission({
          requestId: `codex_${String(params.itemId ?? id)}`,
          ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
          title: 'Apply file changes?',
          ...(params.reason ? { description: String(params.reason) } : {}),
          options: ['Allow once', 'Always allow', 'Deny'],
        })
        this.respond(id, {
          decision: decision.decision === 'always'
            ? 'acceptForSession'
            : decision.decision === 'allow' ? 'accept' : 'decline',
        })
        return
      }
      if (method === 'item/permissions/requestApproval') {
        const decision = await this.ctx.requestPermission({
          requestId: `codex_${String(params.itemId ?? id)}`,
          ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
          title: 'Grant additional permissions?',
          ...(params.reason ? { description: String(params.reason) } : {}),
          options: ['Allow once', 'Always allow', 'Deny'],
        })
        this.respond(id, decision.decision === 'deny'
          ? { permissions: {}, scope: 'turn' }
          : { permissions: params.permissions ?? {}, scope: 'turn' })
        return
      }
      if (method === 'item/tool/requestUserInput') {
        const question = Array.isArray(params.questions) ? params.questions[0] : undefined
        if (question === undefined) {
          this.respond(id, { answers: {} })
          return
        }
        const options = Array.isArray(question.options)
          ? question.options.map((option: any) => ({ label: String(option.label ?? '') }))
          : []
        const answer = await this.ctx.requestQuestion({
          requestId: `codex_${String(question.id ?? id)}`,
          ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
          question: String(question.question ?? question.header ?? 'Codex needs an answer'),
          ...(question.header ? { description: String(question.header) } : {}),
          options,
        })
        this.respond(id, {
          answers: {
            [String(question.id)]: { answers: answer.answers },
          },
        })
        return
      }
      if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
        const decision = await this.ctx.requestPermission({
          requestId: `codex_${String(params.approvalId ?? params.callId ?? id)}`,
          ...(this.currentTurnId === null ? {} : { turnId: this.currentTurnId }),
          title: method === 'execCommandApproval' ? 'Run command?' : 'Apply file changes?',
          ...(params.reason ? { description: String(params.reason) } : {}),
          ...(Array.isArray(params.command) ? { command: params.command.join(' ') } : {}),
          options: ['Allow once', 'Always allow', 'Deny'],
        })
        this.respond(id, {
          decision: decision.decision === 'always'
            ? 'approved_for_session'
            : decision.decision === 'allow'
              ? 'approved'
              : { denied: { rejection: 'The user denied this request.' } },
        })
        return
      }
      this.respondError(id, -32601, `unsupported Codex request: ${method}`)
    } catch (cause) {
      const result = method === 'execCommandApproval' || method === 'applyPatchApproval'
        ? { decision: 'abort' }
        : method === 'item/permissions/requestApproval'
          ? { permissions: {}, scope: 'turn' }
          : method === 'item/tool/requestUserInput'
            ? { answers: {} }
            : { decision: 'cancel' }
      try {
        this.respond(id, result)
      } catch {
        // The connection may already be gone.
      }
      if (!this.closed) {
        this.ctx.emit({ type: 'log', data: {
          stream: 'codex',
          text: `request ${method} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        } })
      }
    }
  }

  private fail(reason: string): void {
    if (this.closed || this.exitReported) return
    this.exitReported = true
    this.closed = true
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
      this.pending.delete(id)
    }
    const turnId = this.currentTurnId
    this.currentTurnId = null
    this.codexTurnId = null
    if (turnId !== null) {
      this.ctx.emit({ type: 'turn.failed', turnId, data: { reason } })
    }
  }
}

function normalizeMode(mode: PermissionMode | undefined): CodexMode {
  if (mode === undefined) return 'full-access'
  if (mode === 'ask' || mode === 'auto' || mode === 'full-access') return mode
  throw new Error(`permission mode is not supported by Codex: ${mode}`)
}

function policyFor(mode: CodexMode, cwd: string): CodexPolicy {
  if (mode === 'ask') {
    return {
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    }
  }
  if (mode === 'auto') {
    return {
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandbox: 'workspace-write',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [cwd],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    }
  }
  return {
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access',
    sandboxPolicy: { type: 'dangerFullAccess' },
  }
}

function mergeEnv(overrides: Record<string, string> | undefined): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  return { ...env, ...(overrides ?? {}) }
}
