import { useMemo } from 'react'
import { Alert, Badge, Button } from '@shared/ui'
import {
  activeWorkerCount,
  canCleanUpWorker,
  formatWorkerDuration,
  groupBotWorkers,
  isActiveWorker,
  isCleanedWorker,
  isWaitingWorker,
  workerElapsedMs,
  workerHasSession,
  workerStatusLabel,
  workerStatusTone,
  type BotWorkerSections,
} from '@shared/bot/worker-status'
import type { BotWorker } from '@shared/client/types/worker'
import { CloseIcon } from '@shared/workbench/icons'
import { useNow } from '@shared/session/chat/use-now'
import { useT } from './i18n'
import type { ReactNode } from 'react'

export interface BotWorkersDockProps {
  botName: string
  workers: BotWorker[]
  error: string | null
  stoppingId: string | null
  cleaningId: string | null
  onClose: () => void
  onOpenWorker: (worker: BotWorker) => void
  onStopWorker: (worker: BotWorker) => void
  onCleanUpWorker: (worker: BotWorker) => void
  onRetry: () => void
}

function sortGroup(workers: BotWorker[]): BotWorker[] {
  return [...workers].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export function BotWorkersDock({
  botName,
  workers,
  error,
  stoppingId,
  cleaningId,
  onClose,
  onOpenWorker,
  onStopWorker,
  onCleanUpWorker,
  onRetry,
}: BotWorkersDockProps) {
  const t = useT()
  const sections = useMemo(() => {
    const grouped = groupBotWorkers(workers)
    return {
      needsYou: sortGroup(grouped.needsYou),
      working: sortGroup(grouped.working),
      finished: sortGroup(grouped.finished),
    }
  }, [workers])
  const active = activeWorkerCount(workers)
  const waiting = workers.filter(isWaitingWorker).length
  const now = useNow(active > 0)

  function renderRow(worker: BotWorker): ReactNode {
    const statusLabel = t(workerStatusLabel(worker))
    const canOpen = workerHasSession(worker)
    const activeWorker = isActiveWorker(worker)
    const cleanable = canCleanUpWorker(worker)
    const cleaned = isCleanedWorker(worker)
    const stopping = stoppingId === worker.id
    const cleaning = cleaningId === worker.id
    const detailParts = [statusLabel]
    if (cleaned) detailParts.push(t('Cleaned up'))
    if (worker.status === 'failed' && worker.error !== undefined && worker.error !== '') {
      detailParts.push(worker.error)
    }
    const detail = detailParts.join(' · ')
    const elapsed = formatWorkerDuration(workerElapsedMs(worker, now))
    const actionPadding = activeWorker ? 'pr-16' : cleanable ? 'pr-24' : 'pr-2.5'
    return (
      <article
        key={worker.id}
        className="group relative flex min-w-0 items-center rounded-md border border-line bg-panel transition-colors hover:border-line-strong hover:bg-panel-raised/40"
        data-worker-id={worker.id}
        data-worker-status={worker.status}
      >
        <button
          type="button"
          disabled={!canOpen}
          aria-label={t('Open worker {title} · {status}', { title: worker.title, status: statusLabel })}
          onClick={() => onOpenWorker(worker)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default ${actionPadding}`}
        >
          <Badge status={workerStatusTone(worker.status)} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink" title={worker.title}>
                {worker.title}
              </span>
              <span className="shrink-0 tabular-nums text-[10px] text-faint group-hover:invisible">
                {elapsed}
              </span>
            </span>
            <span className="mt-0.5 block truncate text-[10.5px] text-muted" title={detail}>
              {detail}
            </span>
          </span>
        </button>
        {activeWorker || cleanable ? (
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
            {activeWorker ? (
              <Button
                size="xs"
                variant="ghost"
                tone="danger"
                loading={stopping}
                disabled={stoppingId !== null && !stopping}
                onClick={() => onStopWorker(worker)}
              >
                {stopping ? t('Stopping…') : t('Stop')}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                loading={cleaning}
                disabled={cleaningId !== null && !cleaning}
                onClick={() => onCleanUpWorker(worker)}
              >
                {t('Clean up…')}
              </Button>
            )}
          </span>
        ) : null}
      </article>
    )
  }

  const renderSection = (key: keyof BotWorkerSections, label: string, rows: BotWorker[]) => {
    if (rows.length === 0) return null
    return (
      <section key={key} className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 px-1 pt-1">
          <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] text-muted">
            {label}
          </span>
          <span className="text-[10px] tabular-nums text-faint">{rows.length}</span>
        </div>
        {rows.map(renderRow)}
      </section>
    )
  }

  return (
    <aside
      aria-label={t('Workers')}
      className="flex w-[320px] shrink-0 flex-col overflow-hidden rounded-md border border-line bg-panel"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
          {t('Workers')}
        </span>
        {active > 0 ? (
          <span className={`text-[10.5px] tabular-nums ${waiting > 0 ? 'text-warning' : 'text-muted'}`}>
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
      {workers.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <strong className="text-[12px] font-medium text-ink">{t('No workers yet')}</strong>
          <p className="text-[11px] leading-relaxed text-muted">
            {t('When {name} dispatches repository work, workers appear here.', { name: botName })}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
          {renderSection('needsYou', t('Needs you'), sections.needsYou)}
          {renderSection('working', t('Working'), sections.working)}
          {renderSection('finished', t('Finished'), sections.finished)}
        </div>
      )}
    </aside>
  )
}
