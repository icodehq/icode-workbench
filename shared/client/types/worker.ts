export type BotWorkerStatus = 'starting' | 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'

export interface BotWorkerPendingRequest {
  requestId: string
  turnId?: string
  kind: 'permission' | 'question' | string
  payload?: unknown
  personOnly?: boolean
  coordinatorNote?: string
}

/** One repository worker dispatched by a Bot. */
export interface BotWorker {
  id: string
  botHostId: string
  botId: string
  botChatId: string
  hostId: string
  hostName: string
  hostOnline: boolean
  repoId: string
  repoName: string
  worktreeId?: string
  worktreePath?: string
  branch?: string
  placement?: string
  sessionId?: string
  turnId?: string
  title: string
  prompt: string
  harness?: string
  model?: string
  status: BotWorkerStatus
  report?: string
  error?: string
  waitReason?: string
  pendingRequest?: BotWorkerPendingRequest
  filesChanged?: number
  additions?: number
  deletions?: number
  createdAt: string
  updatedAt: string
  endedAt?: string
  cleanedAt?: string
  autoCleaned?: boolean
}
