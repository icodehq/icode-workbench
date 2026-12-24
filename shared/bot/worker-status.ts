import type { BotWorker, BotWorkerStatus } from '@shared/client/types/worker'

export type WorkerStatusTone = 'success' | 'processing' | 'warning' | 'error' | 'default'

export const ACTIVE_WORKER_STATUSES: readonly BotWorkerStatus[] = ['starting', 'running', 'waiting']

export function normalizeWorkerStatus(value: string): BotWorkerStatus {
  switch (value) {
    case 'starting':
    case 'running':
    case 'waiting':
    case 'completed':
    case 'failed':
    case 'stopped':
      return value
    default:
      return 'completed'
  }
}

export function isActiveWorker(worker: Pick<BotWorker, 'status'>): boolean {
  return ACTIVE_WORKER_STATUSES.includes(worker.status)
}

export function isWaitingWorker(worker: Pick<BotWorker, 'status'>): boolean {
  return worker.status === 'waiting'
}

export function activeWorkerCount(workers: readonly BotWorker[]): number {
  return workers.filter(isActiveWorker).length
}

export function workerStatusTone(status: BotWorkerStatus): WorkerStatusTone {
  switch (status) {
    case 'starting':
    case 'running':
      return 'processing'
    case 'waiting':
      return 'warning'
    case 'completed':
      return 'success'
    case 'failed':
      return 'error'
    default:
      return 'default'
  }
}

/** Stable translation key for a worker's display status. */
export function workerStatusLabel(worker: Pick<BotWorker, 'status' | 'waitReason'>): string {
  switch (worker.status) {
    case 'starting':
      return 'Starting'
    case 'running':
      return 'Working'
    case 'waiting':
      return worker.waitReason === 'question'
        ? 'Needs answer'
        : worker.waitReason === 'permission'
          ? 'Needs permission'
          : 'Needs input'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    default:
      return 'Stopped'
  }
}

/** True when the worker can be opened as a worktree session. */
export function workerHasSession(worker: Pick<BotWorker, 'sessionId' | 'worktreeId' | 'repoId' | 'hostId'>): boolean {
  return worker.hostId !== '' && worker.repoId !== '' && worker.worktreeId !== undefined &&
    worker.worktreeId !== '' && worker.sessionId !== undefined && worker.sessionId !== ''
}

export interface BotWorkerSections {
  needsYou: BotWorker[]
  working: BotWorker[]
  finished: BotWorker[]
}

export function groupBotWorkers(workers: readonly BotWorker[]): BotWorkerSections {
  const sections: BotWorkerSections = { needsYou: [], working: [], finished: [] }
  for (const worker of workers) {
    if (worker.status === 'waiting') sections.needsYou.push(worker)
    else if (worker.status === 'starting' || worker.status === 'running') sections.working.push(worker)
    else sections.finished.push(worker)
  }
  return sections
}

export function activeWorkersForChat(workers: readonly BotWorker[], chatId: string | null): BotWorker[] {
  if (chatId === null || chatId === '') return []
  return workers.filter((worker) => worker.botChatId === chatId && isActiveWorker(worker))
}

export function waitingWorkersForChat(workers: readonly BotWorker[], chatId: string | null): BotWorker[] {
  if (chatId === null || chatId === '') return []
  return workers.filter((worker) => worker.botChatId === chatId && isWaitingWorker(worker))
}

export function formatWorkerDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m ${seconds}s`
}

export function workerElapsedMs(worker: Pick<BotWorker, 'createdAt' | 'updatedAt' | 'endedAt' | 'status'>, nowMs: number): number {
  const started = Date.parse(worker.createdAt)
  if (!Number.isFinite(started)) return 0
  if (worker.status === 'starting' || worker.status === 'running' || worker.status === 'waiting') {
    return Math.max(0, nowMs - started)
  }
  const ended = worker.endedAt !== undefined ? Date.parse(worker.endedAt) : Date.parse(worker.updatedAt)
  const end = Number.isFinite(ended) ? ended : nowMs
  return Math.max(0, end - started)
}

export function botChatTabTone(
  sessionState: string,
  chatWorkers: readonly BotWorker[],
): 'success' | 'processing' | 'warning' | 'error' | 'default' {
  if (chatWorkers.some(isWaitingWorker)) return 'warning'
  if (chatWorkers.some(isActiveWorker)) return 'processing'
  switch (sessionState) {
    case 'live':
      return 'success'
    case 'starting':
      return 'processing'
    case 'failed':
      return 'error'
    default:
      return 'default'
  }
}

export function activeWorkerLabel(worker: Pick<BotWorker, 'status' | 'waitReason'>): string {
  return workerStatusLabel(worker)
}
