import { useMemo } from 'react'
import { Alert, Badge, Button } from '@shared/ui'
import {
  activeWorkerCount,
  isActiveWorker,
  isWaitingWorker,
  workerHasSession,
  workerStatusLabel,
  workerStatusTone,
} from '@shared/bot/worker-status'
import type { BotWorker } from '@shared/client/types/worker'
import { CloseIcon, SessionIcon, StopIcon } from '@shared/workbench/icons'
import { useT } from './i18n'

export interface BotWorkersDockProps {
  botName: string
  workers: BotWorker[]
  error: string | null
  stoppingId: string | null
  onClose: () => void
  onOpenWorker: (worker: BotWorker) => void
  onStopWorker: (worker: BotWorker) => void
  onRetry: () => void
}

function sortWorkers(workers: readonly BotWorker[]): BotWorker[] {
  const rank = (worker: BotWorker): number => {
    if (worker.status === 'waiting') return 0
    if (worker.status === 'running' || worker.status === 'starting') return 1
    if (worker.status === 'failed') return 2
    if (worker.status === 'completed') return 3
    return 4
  }
  return [...workers].sort((left, right) => {
    const difference = rank(left) - rank(right)
    if (difference !== 0) return difference
    return right.updatedAt.localeCompare(left.updatedAt)
  })
}

function formatWorkerTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function reportPreview(report: string | undefined): string {
  if (report === undefined) return ''
  const compact = report.replace(/\s+/gu, ' ').trim()
  if (compact === '') return ''
  return compact.length > 220 ? `${compact.slice(0, 220)}…` : compact
}

export function BotWorkersDock({
  botName,
  workers,
  error,
  stoppingId,
  onClose,
  onOpenWorker,
  onStopWorker,
  onRetry,
}: BotWorkersDockProps) {
  const t = useT()
  const sorted = useMemo(() => sortWorkers(workers), [workers])
  const active = activeWorkerCount(workers)
  const waiting = workers.filter(isWaitingWorker).length

  return (
    <aside
      aria-label={t('Workers')}
      className="flex w-[288px] shrink-0 flex-col overflow-hidden border-l border-line bg-panel"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
          {t('Workers')}
        </span>
        {active > 0 ? (
          <span className="text-[10.5px] tabular-nums text-muted">
            {waiting > 0
              ? t('{active} active · {waiting} waiting', { active, waiting })
              : t('{active} active', { active })}
          </span>
        ) : null}
        <button
          type="button"
          aria-label={t('Close workers panel')}
          title={t('Close workers panel')}
          onClick={onClose}
          className="ml-auto grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <CloseIcon className="h-3 w-3" />
        </button>
      </div>
      {error !== null ? (
        <div className="shrink-0 px-2 py-2">
          <Alert
            type="error"
            showIcon
            message={error}
            action={<Button size="xs" variant="ghost" onClick={onRetry}>{t('Retry')}</Button>}
          />
        </div>
      ) : null}
      {sorted.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <strong className="text-[12px] font-medium text-ink">{t('No workers yet')}</strong>
          <p className="text-[11px] leading-relaxed text-muted">
            {t('When {name} dispatches repository work, workers appear here.', { name: botName })}
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <ul className="flex flex-col gap-2">
            {sorted.map((worker) => {
              const statusLabel = t(workerStatusLabel(worker))
              const canOpen = workerHasSession(worker)
              const activeWorker = isActiveWorker(worker)
              const stopping = stoppingId === worker.id
              const preview = reportPreview(worker.report)
              const time = formatWorkerTime(worker.updatedAt)
              return (
                <li
                  key={worker.id}
                  className="rounded-md border border-line bg-canvas/40 p-2.5"
                  data-worker-id={worker.id}
                  data-worker-status={worker.status}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Badge status={workerStatusTone(worker.status)} />
                    <span className="truncate text-[12px] font-medium text-ink" title={worker.title}>
                      {worker.title}
                    </span>
                    {time !== '' ? (
                      <span className="ml-auto shrink-0 text-[10px] tabular-nums text-faint">{time}</span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted">
                    <span className={worker.status === 'waiting' ? 'text-warning' : undefined}>{statusLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="min-w-0 truncate" title={`${worker.hostName} · ${worker.repoName}`}>
                      {worker.hostName} · {worker.repoName || worker.repoId}
                    </span>
                  </div>
                  {worker.branch !== undefined && worker.branch !== '' ? (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-faint" title={worker.branch}>
                      {worker.branch}
                    </div>
                  ) : null}
                  {worker.status === 'failed' && worker.error !== undefined && worker.error !== '' ? (
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-danger">{worker.error}</p>
                  ) : preview !== '' ? (
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted">{preview}</p>
                  ) : null}
                  <div className="mt-2 flex items-center gap-1.5">
                    {canOpen ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={<SessionIcon className="h-3 w-3" />}
                        onClick={() => onOpenWorker(worker)}
                      >
                        {t('Open session')}
                      </Button>
                    ) : null}
                    {activeWorker ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        tone="danger"
                        icon={<StopIcon />}
                        loading={stopping}
                        disabled={stoppingId !== null && !stopping}
                        onClick={() => onStopWorker(worker)}
                        className="ml-auto"
                      >
                        {stopping ? t('Stopping…') : t('Stop')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </aside>
  )
}
