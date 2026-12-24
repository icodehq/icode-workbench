import { Badge, Button } from '@shared/ui'
import type { BotWorker } from '@shared/client/types/worker'
import {
  formatWorkerDuration,
  workerElapsedMs,
  workerStatusLabel,
  workerStatusTone,
  isWaitingWorker,
} from '@shared/bot/worker-status'
import { useNow } from '@shared/session/chat/use-now'
import { useT } from '../i18n'

export interface BotWorkerStripProps {
  workers: BotWorker[]
  stoppingId: string | null
  onOpenWorker: (worker: BotWorker) => void
  onStopWorker: (worker: BotWorker) => void
}

export function BotWorkerStrip({
  workers,
  stoppingId,
  onOpenWorker,
  onStopWorker,
}: BotWorkerStripProps) {
  const t = useT()
  const now = useNow(workers.length > 0)
  if (workers.length === 0) return null
  return (
    <div className="chat-dock">
      <div className="mb-1.5 flex flex-col gap-1.5">
        {workers.map((worker) => {
          const label = t(workerStatusLabel(worker))
          const waiting = isWaitingWorker(worker)
          const stopping = stoppingId === worker.id
          const elapsed = formatWorkerDuration(workerElapsedMs(worker, now))
          return (
            <div
              key={worker.id}
              className="group relative flex min-w-0 items-center rounded-md border border-line bg-panel text-[11.5px] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors hover:border-line-strong"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-1.5 pr-16 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
                aria-label={t('Open worker {title} · {status}', { title: worker.title, status: label })}
                onClick={() => onOpenWorker(worker)}
              >
                <Badge status={workerStatusTone(worker.status)} />
                <span className="min-w-0 flex-1 truncate font-medium text-ink">{worker.title}</span>
                <span className={waiting ? 'shrink-0 text-warning' : 'shrink-0 text-muted'}>{label}</span>
                <span className="shrink-0 tabular-nums text-[10px] text-faint group-hover:invisible">
                  {elapsed}
                </span>
              </button>
              <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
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
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
