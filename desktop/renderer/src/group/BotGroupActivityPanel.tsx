import { useMemo, useState, type ReactNode } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import {
  backgroundTaskElapsedMs,
  backgroundTaskStateKey,
  isTaskActive,
} from '@shared/chat/subagents'
import {
  formatWorkerDuration,
  isActiveWorker,
  normalizeWorkerStatus,
  workerElapsedMs,
  workerStatusLabel,
} from '@shared/bot/worker-status'
import type { BotGroup, BotGroupItems, BotGroupMember, BotGroupWorker } from '@shared/client/types/group'
import {
  buildGroupItemsView,
  type GroupItemBackground,
  type GroupItemRecent,
  type GroupItemWorker,
  type GroupSeatCollection,
} from '@shared/group/group-view-model'
import { useNow } from '@shared/session/chat/use-now'
import { Badge, Button } from '@shared/ui'
import { useT } from '../i18n'

export interface BotGroupActivityPanelProps {
  group: BotGroup
  seats?: GroupSeatCollection
  /** Room-wide workers and recent turns from GET /v1/groups/{id}/items. */
  items?: BotGroupItems
  loading?: boolean
  stoppingWorkerId: string | null
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker: (worker: BotGroupWorker) => void
  onOpenRequest?: (memberId: string) => void
  selectedMemberFilter?: string | null
  onSelectMemberFilter?: (memberId: string | null) => void
}

function memberById(group: BotGroup, memberId: string): BotGroupMember | undefined {
  return group.members.find((member) => member.id === memberId)
}

export function BotGroupActivityPanel({
  group,
  seats,
  items,
  loading = false,
  stoppingWorkerId,
  onOpenWorker,
  onStopWorker,
  onOpenRequest,
  selectedMemberFilter = null,
  onSelectMemberFilter,
}: BotGroupActivityPanelProps) {
  const t = useT()
  const [localFilter, setLocalFilter] = useState<string | null>(null)
  const filter = onSelectMemberFilter === undefined ? localFilter : selectedMemberFilter
  const setFilter = onSelectMemberFilter ?? setLocalFilter
  const view = useMemo(
    () => buildGroupItemsView(group, seats, { memberId: filter, ...(items === undefined ? {} : { items }) }),
    [filter, group, items, seats],
  )
  const hasLive = view.workers.some(({ worker }) => isActiveWorker({ status: normalizeWorkerStatus(worker.status) })) ||
    view.background.some(({ task }) => isTaskActive(task))
  const now = useNow(hasLive)

  const renderWorker = ({ worker, memberName }: GroupItemWorker): ReactNode => {
    const status = normalizeWorkerStatus(worker.status)
    const active = isActiveWorker({ status })
    const stopping = stoppingWorkerId === worker.id
    const elapsed = formatWorkerDuration(workerElapsedMs({
      createdAt: worker.createdAt ?? '',
      updatedAt: worker.updatedAt ?? worker.createdAt ?? '',
      endedAt: worker.endedAt,
      status,
    }, now))
    const canOpen = onOpenWorker !== undefined && worker.sessionId !== undefined && worker.sessionId !== '' &&
      worker.worktreeId !== undefined && worker.worktreeId !== '' &&
      worker.hostId !== undefined && worker.hostId !== '' && worker.repoId !== undefined && worker.repoId !== ''
    return (
      <article
        key={worker.id}
        className="group relative flex min-w-0 items-center rounded-md border border-line bg-panel transition-colors hover:border-line-strong hover:bg-panel-raised/40"
        data-group-worker-id={worker.id}
        data-group-worker-status={status}
      >
        <button
          type="button"
          disabled={!canOpen}
          aria-label={t('Open worker {title} · {status}', { title: worker.title || worker.id, status: t(workerStatusLabel({ status })) })}
          onClick={() => onOpenWorker?.(worker)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default ${active ? 'pr-16' : 'pr-2.5'}`}
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink" title={worker.title}>
                {worker.title !== '' ? worker.title : worker.id}
              </span>
              <span className="shrink-0 tabular-nums text-[10px] text-faint group-hover:invisible">{elapsed}</span>
            </span>
            <span className="mt-0.5 block truncate text-[10.5px] text-muted">
              {[memberName, t(workerStatusLabel({ status }))].filter((part) => part !== '').join(' · ')}
            </span>
            <span className="block truncate font-mono text-[9.5px] text-faint">
              {t('Worker dispatch · separate Session')}
            </span>
          </span>
        </button>
        {active ? (
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              loading={stopping}
              disabled={stoppingWorkerId !== null && !stopping}
              onClick={() => onStopWorker(worker)}
            >
              {stopping ? t('Stopping…') : t('Stop')}
            </Button>
          </span>
        ) : null}
      </article>
    )
  }

  const renderBackground = ({ key, memberName, task }: GroupItemBackground): ReactNode => {
    const active = isTaskActive(task)
    const elapsed = backgroundTaskElapsedMs(task, now)
    const label = task.label || task.description || t('Background task')
    return (
      <div
        key={key}
        className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-2"
        data-group-item-task={task.id}
        data-chat-task-state={task.state}
      >
        <Badge status={active ? 'processing' : task.state === 'blocked' ? 'warning' : 'success'} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium text-ink" title={label}>{label}</span>
          <span className="block truncate text-[10.5px] text-muted">
            {[memberName, t(backgroundTaskStateKey(task.state)), elapsed === null ? '' : formatWorkerDuration(elapsed)]
              .filter((part) => part !== '').join(' · ')}
          </span>
        </span>
      </div>
    )
  }

  const renderRecent = (row: GroupItemRecent): ReactNode => (
    <div key={row.id} className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5" data-group-item-recent={row.id}>
      <span className="truncate text-[11.5px] text-ink" title={row.title}>{row.title || t('Post')}</span>
      <span className="text-[10px] text-faint">
        {[row.memberName, statusLabel(row.status, t), row.durationMs === null ? '' : formatWorkerDuration(row.durationMs)]
          .filter((part) => part !== '').join(' · ')}
      </span>
    </div>
  )

  const renderSection = (key: string, label: string, children: ReactNode, count: number) => {
    if (count === 0) return null
    return (
      <section key={key} className="flex flex-col gap-1.5" data-group-items-section={key}>
        <div className="flex items-center gap-2 px-1 pt-1">
          <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] text-muted">{label}</span>
          <span className="text-[10px] tabular-nums text-faint">{count}</span>
        </div>
        {children}
      </section>
    )
  }

  const activeWorkers = view.workers.filter(({ worker }) =>
    isActiveWorker({ status: normalizeWorkerStatus(worker.status) }))
  const finishedWorkers = view.workers.filter(({ worker }) =>
    !isActiveWorker({ status: normalizeWorkerStatus(worker.status) }))

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={t('Group items')}>
      {group.members.length > 1 && onSelectMemberFilter !== undefined ? (
        <div className="flex shrink-0 flex-wrap gap-1 px-2 pt-2" role="group" aria-label={t('Filter by member')}>
          <button
            type="button"
            className={`group-filter-chip${filter === null ? ' is-selected' : ''}`}
            aria-pressed={filter === null}
            data-group-items-filter="all"
            onClick={() => setFilter(null)}
          >
            {t('All members')}
          </button>
          {group.members.map((member) => (
            <button
              key={member.id}
              type="button"
              className={`group-filter-chip${filter === member.id ? ' is-selected' : ''}`}
              aria-pressed={filter === member.id}
              data-group-items-filter={member.id}
              onClick={() => setFilter(member.id === filter ? null : member.id)}
            >
              {member.name}
            </button>
          ))}
        </div>
      ) : null}
      {view.needsYou.length === 0 && view.workers.length === 0 &&
        view.background.length === 0 && view.recent.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <strong className="text-[12px] font-medium text-ink">
            {loading ? t('Loading…') : t('Nothing needs you')}
          </strong>
          {loading ? null : (
            <p className="text-[11px] leading-relaxed text-muted">
              {t('Member questions, background tasks and dispatched workers for this group appear here.')}
            </p>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
          {renderSection(
            'needs-you',
            t('Needs you'),
            view.needsYou.map((entry) => {
              const member = memberById(group, entry.memberId)
              const payload = entry.request.payload as { tool?: unknown; name?: unknown } | undefined
              const tool = typeof payload?.tool === 'string'
                ? payload.tool
                : typeof payload?.name === 'string'
                  ? payload.name
                  : ''
              const kindLabel = entry.request.kind === 'question' ? t('Question') : t('Permission')
              return (
                <div
                  key={`${entry.turnId}:${entry.request.requestId}`}
                  className="flex min-w-0 items-start gap-2 rounded-md border border-warning/40 bg-warning/5 px-2.5 py-2"
                  data-group-pending-request={entry.request.kind}
                >
                  {member !== undefined ? (
                    <BotAvatar
                      sprite={member.avatarSprite}
                      accent={member.avatarAccent}
                      shape={member.avatarShape}
                      color={member.avatarColor}
                      name={member.name}
                      role={member.role}
                      seed={member.botId}
                      variant="compact"
                      className="mt-0.5 h-4 w-4 shrink-0"
                    />
                  ) : (
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium text-ink">
                      {[entry.memberName, kindLabel, tool].filter((value) => value !== '').join(' · ')}
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-muted">
                      {[entry.request.kind === 'question' ? t('Question') : t('Permission'),
                        entry.sessionId === undefined || entry.sessionId === ''
                          ? '' : `seat · ${entry.sessionId.slice(0, 12)}…`]
                        .filter((value) => value !== '').join(' · ')}
                    </span>
                    {onOpenRequest !== undefined ? (
                      <span className="mt-1 block">
                        <Button size="xs" variant="secondary" onClick={() => onOpenRequest(entry.memberId)}>
                          {t('Open request')}
                        </Button>
                      </span>
                    ) : null}
                  </span>
                </div>
              )
            }),
            view.needsYou.length,
          )}
          {renderSection(
            'workers',
            t('Workers'),
            <>
              {activeWorkers.map(renderWorker)}
              {finishedWorkers.slice(0, 4).map(renderWorker)}
            </>,
            view.workers.length,
          )}
          {renderSection(
            'background',
            t('Background'),
            view.background.map(renderBackground),
            view.background.length,
          )}
          {renderSection(
            'recent',
            t('Recent'),
            view.recent.map(renderRecent),
            view.recent.length,
          )}
          <p className="px-1 text-[10px] leading-relaxed text-faint">
            {t('Items aggregate across this group’s member seats. No threads or side chats.')}
          </p>
        </div>
      )}
    </div>
  )
}

function statusLabel(
  status: string,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  switch (status) {
    case 'failed': return t('Failed')
    case 'stopped':
    case 'member_removed': return t('Stopped')
    case 'completed': return t('Completed')
    case 'steered': return t('Steered')
    case 'removed_queue': return t('Removed')
    case 'waiting': return t('Waiting')
    case 'paused': return t('Paused')
    default: return t('Queued')
  }
}
