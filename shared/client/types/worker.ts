export type BotWorkerStatus = 'starting' | 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'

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
  createdAt: string
  updatedAt: string
  endedAt?: string
}
