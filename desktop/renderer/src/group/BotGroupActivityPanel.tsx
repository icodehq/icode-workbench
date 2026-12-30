import { useMemo, type ReactNode } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import {
  formatWorkerDuration,
  isActiveWorker,
  normalizeWorkerStatus,
  workerElapsedMs,
  workerStatusLabel,
  workerStatusTone,
  workerBranchLabel,
} from '@shared/bot/worker-status'
import type { BotGroup, BotGroupMember, BotGroupWorker } from '@shared/client/types/group'
import { useNow } from '@shared/session/chat/use-now'
import { Badge, Button } from '@shared/ui'
import { useT } from '../i18n'

export interface BotGroupActivityPanelProps {
  group: BotGroup
  stoppingWorkerId: string | null
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker: (worker: BotGroupWorker) => void
}

interface MemberWorker {
  worker: BotGroupWorker
  memberName: string
  member?: BotGroupMember
}

function sortWorkers(rows: MemberWorker[]): MemberWorker[] {
  return [...rows].sort((left, right) => {
    const leftActive = isActiveWorker({ status: normalizeWorkerStatus(left.worker.status) }) ? 0 : 1
    const rightActive = isActiveWorker({ status: normalizeWorkerStatus(right.worker.status) }) ? 0 : 1
    if (leftActive !== rightActive) return leftActive - rightActive
    return (right.worker.updatedAt ?? '').localeCompare(left.worker.updatedAt ?? '')
  })
}

/**
 * Room Activity: every member's needs-you requests and workers in one list,
 * mirroring the Bot Chat Activity panel so the right side reads the same in
 * both surfaces.
 */
export function BotGroupActivityPanel({
  group,
  stoppingWorkerId,
  onOpenWorker,
  onStopWorker,
}: BotGroupActivityPanelProps) {
  const t = useT()
  const rows = useMemo(() => {
    const byId = new Map<string, MemberWorker>()
    const memberById = new Map(group.members.map((member) => [member.id, member]))
    for (const post of group.posts) {
      for (const turn of post.turns) {
        for (const worker of turn.workers ?? []) {
          byId.set(worker.id, {
            worker,
            memberName: turn.memberName,
            member: memberById.get(turn.memberId),
          })
        }
      }
    }
    for (const member of group.members) {
      for (const worker of member.activeWorkers ?? []) {
        byId.set(worker.id, {
          worker,
          memberName: member.name,
          member,
        })
      }
    }
    return sortWorkers([...byId.values()])
  }, [group.members, group.posts])

  const activeRows = rows.filter((row) => isActiveWorker({ status: normalizeWorkerStatus(row.worker.status) }))
  const waitingCount = activeRows.filter((row) => normalizeWorkerStatus(row.worker.status) === 'waiting').length
  const finishedRows = rows.filter((row) => !isActiveWorker({ status: normalizeWorkerStatus(row.worker.status) }))
  const pending = group.pendingRequests
  const now = useNow(activeRows.length > 0)

  function renderWorker({ worker, memberName, member }: MemberWorker): ReactNode {
    const status = normalizeWorkerStatus(worker.status)
    const statusLabel = t(status === 'waiting' ? 'Needs input' : workerStatusLabel({ status }))
    const canOpen = onOpenWorker !== undefined && worker.sessionId !== undefined && worker.sessionId !== '' &&
      worker.worktreeId !== undefined && worker.worktreeId !== ''
    const active = isActiveWorker({ status })
    const stopping = stoppingWorkerId === worker.id
    const elapsed = formatWorkerDuration(workerElapsedMs({
      createdAt: worker.createdAt ?? '',
      updatedAt: worker.updatedAt ?? worker.createdAt ?? '',
      endedAt: worker.endedAt,
      status,
    }, now))
    const detail = [memberName, statusLabel, workerBranchLabel(worker)].filter((value) => value !== '').join(' · ')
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
          aria-label={t('Open worker {title} · {status}', { title: worker.title, status: statusLabel })}
          onClick={() => onOpenWorker?.(worker)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default ${active ? 'pr-16' : 'pr-2.5'}`}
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
              className="h-4 w-4 shrink-0"
            />
          ) : (
            <Badge status={workerStatusTone(status)} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink" title={worker.title}>
                {worker.title !== '' ? worker.title : worker.id}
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

  const renderSection = (key: string, label: string, children: ReactNode, count: number) => {
    if (count === 0) return null
    return (
      <section key={key} className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 px-1 pt-1">
          <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] text-muted">
            {label}
          </span>
          <span className="text-[10px] tabular-nums text-faint">{count}</span>
        </div>
        {children}
      </section>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={t('Room activity')}>
      {activeRows.length > 0 ? (
        <div className="shrink-0 px-3 pt-2">
          <span className={`text-[10.5px] tabular-nums ${waitingCount > 0 ? 'text-warning' : 'text-muted'}`}>
            {waitingCount > 0
              ? t('{active} active · {waiting} waiting', { active: activeRows.length, waiting: waitingCount })
              : t('{active} active', { active: activeRows.length })}
          </span>
        </div>
      ) : null}
      {pending.length === 0 && rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <strong className="text-[12px] font-medium text-ink">{t('Nothing needs you')}</strong>
          <p className="text-[11px] leading-relaxed text-muted">
            {t('Member questions and dispatched workers for this room appear here.')}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
          {renderSection(
            'needs-you',
            t('Needs you'),
            pending.map((entry) => {
              const member = group.members.find((candidate) => candidate.id === entry.memberId)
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
                      {entry.memberName}
                    </span>
                    <span className="mt-0.5 block truncate text-[10.5px] text-muted">
                      {[kindLabel, tool].filter((value) => value !== '').join(' · ')}
                    </span>
                  </span>
                </div>
              )
            }),
            pending.length,
          )}
          {renderSection(
            'workers',
            t('Workers'),
            activeRows.map(renderWorker),
            activeRows.length,
          )}
          {renderSection(
            'finished',
            t('Finished'),
            finishedRows.map(renderWorker),
            finishedRows.length,
          )}
        </div>
      )}
    </div>
  )
}
