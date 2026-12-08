import { repoOperationSocketPath, repoOperationSocketURL } from '@shared/client/api/repo-operations'
import { createRepoOperationTicket, type TerminalTicket } from '@shared/client/api/ws-tickets'
import type { Repo } from '@shared/client/types/repo'

export type RepoOperationPhase =
  | 'connecting'
  | 'running'
  | 'done'
  | 'failed'
  | 'error'
  | 'closed'

export interface RepoOperationProgress {
  phase: string
  detail: string
  percent: number | null
  objectsDone: number | null
  objectsTotal: number | null
}

export interface RepoOperationStatus {
  phase: RepoOperationPhase
  repository: Repo | null
  progress: RepoOperationProgress | null
  message: string | null
  code: string | null
  destination: string | null
  unborn: boolean
  cleanup: string | null
  operationId: string | null
  credential: { used: boolean; persistence: string } | null
  /** The socket closed after start; background work continues on the host. */
  background: boolean
}

export interface RepoOperationInput {
  operation: 'init' | 'retry' | 'clone'
  path?: string
  repoId?: string
  url?: string
  parent?: string
  name?: string
  defaultBranch?: string
  identity?: { name: string; email: string }
  auth?: {
    kind: 'https' | 'ssh'
    username?: string
    password?: string
    attemptId?: string
  }
}

export interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
}

export interface RepoOperationControllerOptions {
  hostId: string
  onStatus: (status: RepoOperationStatus) => void
  requestTicket?: (signal: AbortSignal) => Promise<TerminalTicket>
  createSocket?: (url: string) => SocketLike
  socketOrigin?: string
}

const INITIAL_STATUS: RepoOperationStatus = {
  phase: 'connecting',
  repository: null,
  progress: null,
  message: null,
  code: null,
  destination: null,
  unborn: false,
  cleanup: null,
  operationId: null,
  credential: null,
  background: false,
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asRepo(value: unknown): Repo | null {
  if (value === null || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'string' || typeof candidate.path !== 'string') return null
  return candidate as unknown as Repo
}

function defaultSocketOrigin(): string {
  return typeof window !== 'undefined' ? window.location.href : 'http://localhost/'
}

/**
 * One repository-operation connection: request a single-use ticket, open the
 * WebSocket, send the start frame, and translate progress/terminal frames.
 * A closed socket after `started` means the host keeps preparing in the
 * background; it is not an error.
 */
export class RepoOperationController {
  private readonly hostId: string
  private readonly onStatus: (status: RepoOperationStatus) => void
  private readonly requestTicket: (signal: AbortSignal) => Promise<TerminalTicket>
  private readonly createSocket: (url: string) => SocketLike
  private readonly socketOrigin: string
  private status: RepoOperationStatus = INITIAL_STATUS
  private socket: SocketLike | null = null
  private ticketAbort: AbortController | null = null
  private started = false
  private terminal = false
  private disposed = false

  constructor(options: RepoOperationControllerOptions) {
    this.hostId = options.hostId
    this.onStatus = options.onStatus
    this.requestTicket = options.requestTicket
      ?? ((signal) => createRepoOperationTicket(this.hostId, signal))
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike)
    this.socketOrigin = options.socketOrigin ?? defaultSocketOrigin()
  }

  start(input: RepoOperationInput): void {
    if (this.started || this.disposed) return
    this.started = true
    this.ticketAbort = new AbortController()
    this.emit({ phase: 'connecting' })
    void this.requestTicket(this.ticketAbort.signal)
      .then((ticket) => {
        if (this.disposed) return
        this.connect(ticket, input)
      })
      .catch((cause: unknown) => {
        if (this.disposed) return
        this.fail(cause instanceof Error ? cause.message : 'Unable to start the operation.')
      })
  }

  cancel(): void {
    if (this.disposed || this.socket === null || this.terminal) return
    this.socket.send(JSON.stringify({ type: 'cancel' }))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.ticketAbort?.abort()
    this.ticketAbort = null
    const socket = this.socket
    this.socket = null
    if (socket !== null) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      socket.close(1000)
    }
  }

  private connect(ticket: TerminalTicket, input: RepoOperationInput): void {
    const path = repoOperationSocketPath(this.hostId, ticket.ticket)
    const socket = this.createSocket(repoOperationSocketURL(this.socketOrigin, path))
    this.socket = socket
    socket.onopen = () => {
      if (this.disposed) return
      socket.send(JSON.stringify({
        type: 'start',
        operation: input.operation,
        ...(input.path !== undefined ? { path: input.path } : {}),
        ...(input.repoId !== undefined ? { repoId: input.repoId } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.parent !== undefined ? { parent: input.parent } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.defaultBranch !== undefined ? { defaultBranch: input.defaultBranch } : {}),
        ...(input.identity !== undefined ? { identity: input.identity } : {}),
        ...(input.auth !== undefined ? { auth: input.auth } : {}),
      }))
    }
    socket.onmessage = (event) => {
      if (this.disposed || typeof event.data !== 'string') return
      let frame: unknown
      try {
        frame = JSON.parse(event.data)
      } catch {
        this.fail('The host sent an unreadable operation frame.')
        return
      }
      this.handle(frame)
    }
    socket.onerror = () => {
      if (this.disposed || this.terminal) return
      this.fail('Unable to connect to the host.')
    }
    socket.onclose = () => {
      if (this.disposed || this.terminal) return
      if (this.status.phase === 'running') {
        this.terminal = true
        this.emit({
          phase: 'closed',
          background: true,
          message: 'Preparation continues in the background.',
        })
        return
      }
      this.fail('The host connection closed.')
    }
  }

  private handle(value: unknown): void {
    if (value === null || typeof value !== 'object') return
    const frame = value as Record<string, unknown>
    const type = frame.type
    if (type === 'ready') return
    if (type === 'started') {
      this.emit({
        phase: 'running',
        repository: asRepo(frame.repository) ?? this.status.repository,
        operationId: asString(frame.streamId) ?? this.status.operationId,
      })
      return
    }
    if (type === 'progress') {
      const phase = asString(frame.phase) ?? 'preparing'
      const detail = asString(frame.detail) ?? ''
      this.emit({
        phase: 'running',
        progress: {
          phase,
          detail,
          percent: typeof frame.percent === 'number' ? frame.percent : null,
          objectsDone: typeof frame.objectsDone === 'number' ? frame.objectsDone : null,
          objectsTotal: typeof frame.objectsTotal === 'number' ? frame.objectsTotal : null,
        },
      })
      return
    }
    if (type === 'done') {
      this.terminal = true
      const credentialFrame = (frame.credential !== null && typeof frame.credential === 'object')
        ? frame.credential as Record<string, unknown>
        : null
      this.emit({
        phase: 'done',
        repository: asRepo(frame.repository) ?? this.status.repository,
        progress: null,
        destination: asString(frame.destination),
        unborn: frame.unborn === true,
        cleanup: asString(frame.cleanup),
        operationId: asString(frame.streamId) ?? this.status.operationId,
        credential: credentialFrame === null ? null : {
          used: credentialFrame.used === true,
          persistence: asString(credentialFrame.persistence) ?? 'not-applicable',
        },
      })
      this.closeSocket()
      return
    }
    if (type === 'failed') {
      this.terminal = true
      const error = (frame.error !== null && typeof frame.error === 'object')
        ? frame.error as Record<string, unknown>
        : null
      this.emit({
        phase: 'failed',
        repository: asRepo(frame.repository) ?? this.status.repository,
        message: asString(error?.message) ?? 'The operation failed.',
        code: asString(error?.code),
        destination: asString(frame.destination),
        unborn: frame.unborn === true,
        cleanup: asString(frame.cleanup),
      })
      this.closeSocket()
      return
    }
    if (type === 'cancelled') {
      this.terminal = true
      this.emit({
        phase: 'closed',
        message: 'The operation was cancelled.',
        destination: asString(frame.destination),
        cleanup: asString(frame.cleanup),
      })
      this.closeSocket()
      return
    }
    if (type === 'error') {
      this.terminal = true
      this.emit({
        phase: 'error',
        message: asString(frame.message) ?? 'The host rejected the operation.',
        code: asString(frame.code),
      })
      this.closeSocket()
    }
  }

  private fail(message: string): void {
    if (this.terminal) return
    this.terminal = true
    this.emit({ phase: 'error', message })
    this.closeSocket()
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    if (socket !== null) socket.close(1000)
  }

  private emit(partial: Partial<RepoOperationStatus>): void {
    this.status = { ...this.status, ...partial }
    if (!this.disposed) this.onStatus(this.status)
  }
}
