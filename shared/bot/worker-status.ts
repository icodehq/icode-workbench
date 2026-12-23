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
