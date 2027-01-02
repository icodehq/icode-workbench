import { useMemo } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import {
  ACTIVE_WORKER_STATUSES,
  formatWorkerDuration,
  normalizeWorkerStatus,
  workerStatusLabel,
  workerStatusTone,
  workerBranchLabel,
} from '@shared/bot/worker-status'
import type { BotGroup, BotGroupItems, BotGroupWorker } from '@shared/client/types/group'
import { useNow } from '@shared/session/chat/use-now'
import { Badge, Button } from '@shared/ui'
import { useT } from '../i18n'

export interface GroupWorkerStripProps {
  group: BotGroup
  /** Room-wide workers from GET /v1/groups/{id}/items (cross-page). */
  items?: BotGroupItems
  stoppingWorkerId: string | null
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker: (worker: BotGroupWorker) => void
}

export function GroupWorkerStrip({
  group,
  items,
  stoppingWorkerId,
  onOpenWorker,
  onStopWorker,
}: GroupWorkerStripProps) {
  const t = useT()
  const rows = useMemo(() => {
    const byId = new Map<string, { worker: BotGroupWorker; memberName: string }>()
    if (items !== undefined) {
      for (const entry of items.workers) {
        byId.set(entry.worker.id, { worker: entry.worker, memberName: entry.memberName })
      }
    }
    // The loaded page and shell are fresher than a cached /items response.
    for (const member of group.members) {
      for (const worker of member.activeWorkers ?? []) {
        byId.set(worker.id, { worker, memberName: member.name })
      }
    }
    for (const post of group.posts) {
      for (const turn of post.turns) {
        for (const worker of turn.workers ?? []) {
          byId.set(worker.id, { worker, memberName: turn.memberName })
        }
      }
    }
    const list = [...byId.values()].sort((left, right) => {
      const leftActive = ACTIVE_WORKER_STATUSES.includes(normalizeWorkerStatus(left.worker.status)) ? 0 : 1
      const rightActive = ACTIVE_WORKER_STATUSES.includes(normalizeWorkerStatus(right.worker.status)) ? 0 : 1
      if (leftActive !== rightActive) return leftActive - rightActive
      return (right.worker.updatedAt ?? '').localeCompare(left.worker.updatedAt ?? '')
    })
    const active = list.filter(({ worker }) => ACTIVE_WORKER_STATUSES.includes(normalizeWorkerStatus(worker.status)))
    return active.length > 0 ? active : list.slice(0, 1)
  }, [group.members, group.posts, items])
  const hasActive = rows.some(({ worker }) =>
    ACTIVE_WORKER_STATUSES.includes(normalizeWorkerStatus(worker.status)))
  const now = useNow(hasActive)
  if (rows.length === 0) return null
  return (
    <div className="chat-worker-strip" data-group-worker-strip="">
      <div className="mb-1.5 flex flex-col gap-1.5">
        {rows.map(({ worker, memberName }) => {
          const status = normalizeWorkerStatus(worker.status)
          const active = ACTIVE_WORKER_STATUSES.includes(status)
          const canOpen = worker.sessionId !== undefined && worker.sessionId !== ''
            && worker.worktreeId !== undefined && worker.worktreeId !== ''
            && worker.hostId !== undefined && worker.hostId !== ''
            && worker.repoId !== undefined && worker.repoId !== ''
          const started = worker.createdAt !== undefined ? Date.parse(worker.createdAt) : NaN
          const ended = worker.endedAt !== undefined ? Date.parse(worker.endedAt) : NaN
          const elapsed = Number.isFinite(started)
            ? formatWorkerDuration((Number.isFinite(ended) ? ended : now) - started)
            : ''
          const title = worker.title !== '' ? worker.title : worker.id
          const statusLabel = t(workerStatusLabel({ status }))
          const meta = [memberName, workerBranchLabel(worker), elapsed].filter((part) => part !== '').join(' · ')
          const report = (worker.error ?? worker.report ?? '').trim()
          const member = group.members.find((entry) => entry.name === memberName)
          return (
            <div
              key={worker.id}
              className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-1.5 text-[11.5px]"
              data-group-worker-strip-row={worker.id}
              data-group-worker-strip-state={active ? 'active' : 'recent'}
            >
              {member !== undefined ? (
                <BotAvatar sprite={member.avatarSprite} accent={member.avatarAccent} shape={member.avatarShape} color={member.avatarColor} name={member.name} role={member.role} seed={member.botId} variant="compact" className="h-4 w-4 shrink-0" />
              ) : (
                <Badge status={workerStatusTone(status)} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink" title={title}>{title}</span>
                <span className="block truncate text-[10px] text-faint" title={meta}>
                  {active
                    ? t('Worker dispatch · {detail} · separate Session', { detail: meta })
                    : t('Recently finished · {detail}', {
                        detail: [statusLabel, meta].filter((part) => part !== '').join(' · '),
                      })}
                </span>
                {report !== '' ? (
                  <span className="block truncate text-[10px] text-muted" title={report}>
                    {report.slice(0, 180)}
                  </span>
                ) : null}
              </span>
              <Button
                size="xs"
                variant="secondary"
                disabled={!canOpen || onOpenWorker === undefined}
                title={canOpen ? t('Open worker {title}', { title }) : title}
                onClick={() => onOpenWorker?.(worker)}
              >
                {t('Open')}
              </Button>
              {active ? (
                <Button
                  size="xs"
                  variant="ghost"
                  tone="danger"
                  loading={stoppingWorkerId === worker.id}
                  disabled={stoppingWorkerId !== null && stoppingWorkerId !== worker.id}
                  onClick={() => onStopWorker(worker)}
                >
                  {stoppingWorkerId === worker.id ? t('Stopping…') : t('Stop')}
                </Button>
              ) : null}
              <span className="sr-only">{statusLabel}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
