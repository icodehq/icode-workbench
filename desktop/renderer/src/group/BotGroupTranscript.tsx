import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'

import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import { splitGroupMentions, type GroupMentionMember } from '@shared/bot/group-mentions'
import { botGroupImagePreviewPath } from '@shared/client/api/groups'
import type {
  BotGroup,
  BotGroupAttachment,
  BotGroupMember,
  BotGroupPost,
  BotGroupPostAuthor,
  BotGroupReceipt,
  BotGroupTurn,
  BotGroupWorker,
} from '@shared/client/types/group'
import {
  ACTIVE_WORKER_STATUSES,
  formatWorkerDuration,
  normalizeWorkerStatus,
  workerStatusLabel,
  workerStatusTone,
  workerBranchLabel,
} from '@shared/bot/worker-status'
import type { GroupOptimisticPost } from '@shared/group/group-transcript'
import {
  projectGroupTurn,
  seatViewFor,
  type GroupSeatCollection,
  type GroupSeatView,
  type GroupTurnProjection,
} from '@shared/group/group-view-model'
import { BotFileLinksContext, type BotFileLinksValue } from '@shared/session/chat/transcript/bot-file-links'
import { ChatRowView } from '@shared/session/chat/transcript/ChatRowView'
import { useNow } from '@shared/session/chat/use-now'
import { Badge, Button, Dialog } from '@shared/ui'
import { Copy, ImageOff } from '@shared/ui/icons'
import { useT } from '../i18n'
import { groupTurnTimeLabel } from './format'
import { GroupReceipts } from './GroupReceipts'
import {
  EMPTY_GROUP_RECEIPTS,
  groupReceiptsEqual,
  indexGroupReceipts,
} from './group-receipts'
import { GroupTurnRowsCache, useGroupTurnRows } from './group-turn-rows-cache'
import type { OptimisticGroupAttachment } from './optimistic-attachments'

export type BotGroupOptimisticPost = GroupOptimisticPost

/**
 * Row index span covered by a DOM selection inside the virtualized transcript.
 * The selected rows are pinned into the virtualizer range so a drag selection
 * that leaves the viewport keeps its rows mounted for copy/quote actions.
 */
export function selectionRowRange(
  root: HTMLElement | null,
  startContainer: Node | null,
  endContainer: Node | null,
  rowCount: number,
): { start: number; end: number } | null {
  if (root === null || rowCount <= 0) return null
  const indexFor = (node: Node | null): number | null => {
    if (node === null) return null
    const element = node instanceof Element ? node : node.parentElement
    if (element === null) return null
    const row = element.closest<HTMLElement>('[data-index]')
    if (row === null || !root.contains(row)) return null
    const index = Number(row.dataset.index)
    return Number.isInteger(index) && index >= 0 && index < rowCount ? index : null
  }
  const startIndex = indexFor(startContainer)
  const endIndex = indexFor(endContainer)
  if (startIndex === null || endIndex === null) return null
  return { start: Math.min(startIndex, endIndex), end: Math.max(startIndex, endIndex) }
}

/** Adds every selected row index to the virtualizer's visible row set. */
export function pinSelectedRows(
  indices: readonly number[],
  range: { start: number; end: number } | null,
  rowCount: number,
): number[] {
  if (range === null || rowCount <= 0) return [...indices]
  const start = Math.max(0, range.start)
  const end = Math.min(rowCount - 1, range.end)
  if (start > end) return [...indices]
  const next = new Set(indices)
  for (let index = start; index <= end; index += 1) next.add(index)
  return [...next].sort((left, right) => left - right)
}

export interface BotGroupTranscriptProps {
  group: BotGroup
  seats?: GroupSeatCollection
  optimisticPosts: readonly BotGroupOptimisticPost[]
  retryingTurnId: string | null
  stoppingTurnId?: string | null
  /** Scroll viewport for the virtualized timeline. Without it rows render inline (tests). */
  scrollElement?: HTMLElement | null
  loadingEarlier?: boolean
  earlierError?: string | null
  onLoadEarlier?: () => void
  onRetryTurn: (turn: BotGroupTurn) => void
  onStopTurn: (turn: BotGroupTurn) => void
  onReplyToTurn: (turn: BotGroupTurn) => void
  onRetryPost?: (post: BotGroupOptimisticPost) => void
  onDiscardPost?: (post: BotGroupOptimisticPost) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId?: string | null
  onOpenSubagent?: (memberId: string, agentId: string) => void
  /** Shared per-room lazy frozen-row cache. */
  turnRowsCache?: GroupTurnRowsCache
}

const TIMELINE_OVERSCAN = 8

function postTimeLabel(createdAt: string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(date)
}

function GroupPostImage({ name, src }: { name: string; src: string }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const viewLabel = `${t('View image')}: ${name}`
  return (
    <>
      <Button
        variant="secondary"
        size="icon"
        title={name}
        aria-label={viewLabel}
        className="chat-row-attachment-image size-16 overflow-hidden rounded-md border-line bg-panel-raised p-0 text-muted pointer-coarse:size-16"
        onClick={() => setOpen(true)}
      >
        {failed ? (
          <ImageOff className="size-4" aria-hidden="true" />
        ) : (
          <img
            src={src}
            alt={name}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            onError={() => setFailed(true)}
          />
        )}
      </Button>
      <Dialog open={open} title={name} onClose={() => setOpen(false)} className="max-w-3xl">
        {failed ? (
          <p className="py-8 text-center text-label text-muted">{t('Preview unavailable')}</p>
        ) : (
          <img
            src={src}
            alt={name}
            className="mx-auto max-h-[70vh] w-auto max-w-full object-contain"
          />
        )}
      </Dialog>
    </>
  )
}

interface GroupPostAttachmentView {
  key: string
  name: string
  src: string
}

interface GroupPostRowProps {
  text: string
  createdAt: string
  members: readonly GroupMentionMember[]
  groupId: string
  author?: BotGroupPostAuthor
  authorMember?: BotGroupMember
  persistedAttachments?: readonly BotGroupAttachment[]
  optimisticAttachments?: readonly OptimisticGroupAttachment[]
  pending?: boolean
  failed?: boolean
  error?: string
  onRetry?: () => void
  onDiscard?: () => void
}

const GroupPostRow = memo(function GroupPostRow({
  text,
  createdAt,
  members,
  groupId,
  author,
  authorMember,
  persistedAttachments = [],
  optimisticAttachments = [],
  pending = false,
  failed = false,
  error,
  onRetry,
  onDiscard,
}: GroupPostRowProps) {
  const t = useT()
  const segments = useMemo(() => splitGroupMentions(text, members), [text, members])
  const [copied, setCopied] = useState(false)
  const attachments = useMemo<GroupPostAttachmentView[]>(() => [
    ...persistedAttachments.map((attachment) => ({
      key: attachment.id,
      name: attachment.name,
      src: botGroupImagePreviewPath(groupId, attachment.path),
    })),
    ...optimisticAttachments
      .filter((attachment) => attachment.previewUrl !== null && attachment.previewUrl !== '')
      .map((attachment) => ({
        key: attachment.id,
        name: attachment.name,
        src: attachment.previewUrl ?? '',
      })),
  ], [groupId, optimisticAttachments, persistedAttachments])

  async function copy(): Promise<void> {
    try {
      if (navigator.clipboard === undefined) return
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard permission can be denied.
    }
  }

  if (author !== undefined) {
    return (
      <article
        className="group-post-bot"
        aria-label={t('Post from {name}', { name: author.name })}
        data-group-post-author={author.botId}
      >
        <div className="group-reply">
          <div className="group-reply-head">
            <BotAvatar
              sprite={authorMember?.avatarSprite}
              accent={authorMember?.avatarAccent}
              shape={authorMember?.avatarShape}
              color={authorMember?.avatarColor}
              name={author.name}
              role={authorMember?.role}
              seed={author.botId}
              variant="compact"
            />
            <span className="group-reply-name">{author.name}</span>
            <span className="group-reply-handoff" data-group-post-bot-marker="">{t('Bot')}</span>
            <time className="group-reply-time">{postTimeLabel(createdAt)}</time>
            {text !== '' ? (
              <button
                type="button"
                className="chat-action-button chat-copy-button"
                aria-label={t('Copy message')}
                title={copied ? t('Copied') : t('Copy message')}
                onClick={() => { void copy() }}
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {text !== '' ? (
            <div className="whitespace-pre-wrap text-[12.5px] leading-[1.55] text-ink">
              {segments.map((segment, index) => (
                segment.type === 'mention'
                  ? <span key={index} className="group-mention">{segment.text}</span>
                  : <span key={index}>{segment.text}</span>
              ))}
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div className="chat-row-attachments">
              {attachments.map((attachment) => (
                <GroupPostImage key={attachment.key} name={attachment.name} src={attachment.src} />
              ))}
            </div>
          ) : null}
        </div>
      </article>
    )
  }
  return (
    <div
      className={`chat-row chat-user${pending ? ' chat-pending' : ''}${failed ? ' chat-post-failed' : ''}`}
      aria-busy={pending || undefined}
      data-group-post-state={failed ? 'failed' : pending ? 'sending' : 'sent'}
    >
      {text !== '' ? (
        <div className="chat-user-text">
          {segments.map((segment, index) => (
            segment.type === 'mention'
              ? <span key={index} className="group-mention">{segment.text}</span>
              : <span key={index}>{segment.text}</span>
          ))}
        </div>
      ) : null}
      {attachments.length > 0 ? (
        <div className="chat-row-attachments">
          {attachments.map((attachment) => (
            <GroupPostImage key={attachment.key} name={attachment.name} src={attachment.src} />
          ))}
        </div>
      ) : null}
      {failed ? (
        <div className="group-post-failed" role="alert">
          <span>{error !== undefined && error !== '' ? error : t('The post could not be sent.')}</span>
          {onRetry !== undefined ? (
            <Button size="xs" onClick={onRetry}>{t('Retry')}</Button>
          ) : null}
          {onDiscard !== undefined ? (
            <Button size="xs" variant="ghost" onClick={onDiscard}>{t('Discard')}</Button>
          ) : null}
        </div>
      ) : null}
      <div className="chat-user-meta is-hover-only">
        {text !== '' ? (
          <button
            type="button"
            className="chat-action-button chat-copy-button"
            aria-label={t('Copy message')}
            title={copied ? t('Copied') : t('Copy message')}
            onClick={() => { void copy() }}
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
        {pending ? <span className="chat-user-sending">{t('Sending…')}</span> : null}
        <time className="chat-message-time">{postTimeLabel(createdAt)}</time>
      </div>
    </div>
  )
})

const GroupTurnWorkers = memo(function GroupTurnWorkers({
  workers,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
}: {
  workers: readonly BotGroupWorker[]
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
}) {
  const t = useT()
  const hasActive = workers.some((worker) => (
    ACTIVE_WORKER_STATUSES.includes(normalizeWorkerStatus(worker.status))
  ))
  const now = useNow(hasActive)
  if (workers.length === 0) return null
  return (
    <div className="group-turn-workers" data-group-turn-workers={workers.length}>
      {workers.map((worker) => {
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
        const statusLabel = t(workerStatusLabel({ status }))
        const detail = ((worker.error ?? '') !== '' ? worker.error ?? '' : worker.report ?? '').trim()
        const preview = detail.length > 220 ? `${detail.slice(0, 220)}…` : detail
        const title = worker.title !== '' ? worker.title : worker.id
        return (
          <div
            key={worker.id}
            className="group-turn-worker"
            data-group-worker={worker.id}
            data-group-worker-status={worker.status}
          >
            <Badge status={workerStatusTone(status)} />
            <button
              type="button"
              className="group-turn-worker-main"
              disabled={!canOpen || onOpenWorker === undefined}
              aria-label={t('Open worker {title}', { title })}
              title={canOpen ? t('Open worker {title}', { title }) : title}
              onClick={() => onOpenWorker?.(worker)}
            >
              <span className="group-turn-worker-top">
                <span className="group-turn-worker-title">{title}</span>
                <span className="group-turn-worker-meta">
                  {[statusLabel, workerBranchLabel(worker), elapsed].filter((part) => part !== '').join(' · ')}
                </span>
              </span>
              {preview !== '' ? (
                <span className="group-turn-worker-detail" title={detail}>{preview}</span>
              ) : null}
            </button>
            {active && onStopWorker !== undefined ? (
              <Button
                size="xs"
                variant="ghost"
                tone="danger"
                loading={stoppingWorkerId === worker.id}
                disabled={stoppingWorkerId !== null && stoppingWorkerId !== worker.id}
                aria-label={t('Stop worker {title}', { title })}
                onClick={() => onStopWorker(worker)}
              >
                {stoppingWorkerId === worker.id ? t('Stopping…') : t('Stop')}
              </Button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
})

function TurnStatusNote({ turn, projection, t }: {
  turn: BotGroupTurn
  projection: GroupTurnProjection
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  if (projection.status === 'queued') {
    return <div className="group-turn-state">{t('Queued')}</div>
  }
  if (projection.status === 'paused') {
    return <div className="group-turn-state">{t('Paused after stop')}</div>
  }
  if (projection.status === 'waiting_host') {
    return <div className="group-turn-state">{t('Host offline — waiting to reconnect')}</div>
  }
  if (projection.status === 'starting') {
    return <div className="group-turn-state">{t('Starting…')}</div>
  }
  if (projection.status === 'steered') {
    return (
      <div className="group-turn-state" data-group-turn-steered="">
        {t('Steered into {name}’s running turn', { name: turn.memberName })}
      </div>
    )
  }
  if (projection.status === 'removed_queue') {
    return <div className="group-turn-state">{t('Removed from queue')}</div>
  }
  if (projection.status === 'member_removed') {
    return <div className="group-turn-state">{t('Member removed')}</div>
  }
  if (projection.status === 'stopped') {
    return (
      <div className="group-turn-state">
        {turn.error !== undefined && turn.error !== '' ? turn.error : t('Stopped')}
      </div>
    )
  }
  if (projection.status === 'failed') {
    return (
      <div className="group-turn-error" role="alert">
        {turn.error !== undefined && turn.error !== '' ? turn.error : t('The member turn failed.')}
      </div>
    )
  }
  if (projection.status === 'completed' && projection.rows.length === 0) {
    return (
      <p className="m-0 text-[11.5px] text-muted">
        {t('The member finished without a reply.')}
      </p>
    )
  }
  return null
}

function seatHasTurnRows(seat: GroupSeatView | undefined, operationId: string): boolean {
  const state = seat?.state
  if (state === null || state === undefined || operationId === '') return false
  if ((state.streaming?.[operationId] ?? '') !== '') return true
  return state.items.some((item) => item.turnId === operationId)
}

interface GroupTurnRowProps {
  groupId: string
  workspaceRoot: string
  turn: BotGroupTurn
  receipts: readonly BotGroupReceipt[]
  seat: GroupSeatView | undefined
  retrying: boolean
  stopping: boolean
  onRetryTurn: (turn: BotGroupTurn) => void
  onStopTurn: (turn: BotGroupTurn) => void
  onReplyToTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  turnRowsCache: GroupTurnRowsCache
  onOpenSubagent?: (memberId: string, agentId: string) => void
}

function isLiveTurnStatus(turn: BotGroupTurn): boolean {
  return turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting'
}

function sameItemRefs(left: readonly unknown[], right: readonly unknown[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/** Terminal/queued turns only care about the slice of seat state for their operation. */
function turnSeatEqual(turn: BotGroupTurn, left: GroupSeatView | undefined, right: GroupSeatView | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  if (isLiveTurnStatus(turn)) return false
  const operationId = turn.operationId || turn.hostTurnId || ''
  if (operationId === '') {
    return left.state === right.state && left.harness === right.harness
  }
  const leftState = left.state
  const rightState = right.state
  if (leftState === rightState) return true
  if (leftState === null || rightState === null || leftState === undefined || rightState === undefined) return false
  if (leftState.supportsTaskStop !== rightState.supportsTaskStop) return false
  if ((leftState.streaming?.[operationId] ?? '') !== (rightState.streaming?.[operationId] ?? '')) return false
  if (leftState.compacting?.[operationId] !== rightState.compacting?.[operationId]) return false
  if (!sameItemRefs(
    leftState.items.filter((item) => item.turnId === operationId),
    rightState.items.filter((item) => item.turnId === operationId),
  )) return false
  if (!sameItemRefs(
    leftState.turns.filter((entry) => entry.turnId === operationId),
    rightState.turns.filter((entry) => entry.turnId === operationId),
  )) return false
  return sameItemRefs(
    leftState.requests.filter((entry) => entry.turnId === operationId),
    rightState.requests.filter((entry) => entry.turnId === operationId),
  )
}

function areTurnRowPropsEqual(previous: GroupTurnRowProps, next: GroupTurnRowProps): boolean {
  return previous.groupId === next.groupId &&
    previous.workspaceRoot === next.workspaceRoot &&
    previous.turn === next.turn &&
    groupReceiptsEqual(previous.receipts, next.receipts) &&
    previous.retrying === next.retrying &&
    previous.stopping === next.stopping &&
    previous.onRetryTurn === next.onRetryTurn &&
    previous.onStopTurn === next.onStopTurn &&
    previous.onReplyToTurn === next.onReplyToTurn &&
    previous.onOpenFileLink === next.onOpenFileLink &&
    previous.onRefuseFileLink === next.onRefuseFileLink &&
    previous.turnRowsCache === next.turnRowsCache &&
    previous.onOpenSubagent === next.onOpenSubagent &&
    turnSeatEqual(next.turn, previous.seat, next.seat)
}

const GroupTurnRow = memo(function GroupTurnRow({
  groupId,
  workspaceRoot,
  turn,
  receipts,
  seat,
  retrying,
  stopping,
  onRetryTurn,
  onStopTurn,
  onReplyToTurn,
  onOpenFileLink,
  onRefuseFileLink,
  turnRowsCache,
  onOpenSubagent,
}: GroupTurnRowProps) {
  const t = useT()
  const live = turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting'
  const tickNow = useNow(live)
  const now = live
    ? tickNow
    : (() => {
        const parsed = Date.parse(turn.endedAt ?? turn.updatedAt ?? turn.createdAt)
        return Number.isFinite(parsed) ? parsed : tickNow
      })()
  const operationId = turn.operationId || turn.hostTurnId || ''
  const terminal = turn.status === 'completed' || turn.status === 'failed' || turn.status === 'cancelled'
  const needsRows = terminal && operationId !== '' && !seatHasTurnRows(seat, operationId)
  const rowsState = useGroupTurnRows(turnRowsCache, groupId, turn.id, needsRows)
  const frozenOverride = needsRows && rowsState.status === 'ready' ? rowsState.frozen : undefined
  const projection = useMemo(
    () => projectGroupTurn(turn, seat, now, workspaceRoot, frozenOverride),
    [frozenOverride, now, seat, turn, workspaceRoot],
  )
  const links = useMemo<BotFileLinksValue>(() => ({
    openFile: (path: string) => onOpenFileLink(path, turn.memberId),
    refuse: onRefuseFileLink,
  }), [onOpenFileLink, onRefuseFileLink, turn.memberId])
  const handoffTo = turn.handoffTo ?? []
  const active = projection.status === 'working' || projection.status === 'waiting' ||
    projection.status === 'compacting' || projection.status === 'starting'
  const seatsTaskStop = seat?.state?.supportsTaskStop === true
  const stoppingKeys = seat?.controller?.taskStop.stoppingKeys
  const onStopTask = useMemo(() => (
    seat?.controller === undefined
      ? undefined
      : (taskKey: string) => { seat.controller?.stopTask(taskKey) }
  ), [seat])
  const onOpenAgent = useMemo(() => (
    onOpenSubagent === undefined
      ? undefined
      : (agentId: string) => onOpenSubagent(turn.memberId, agentId)
  ), [onOpenSubagent, turn.memberId])
  const ownedOnStop = useMemo(() => (
    active ? () => onStopTurn(turn) : undefined
  ), [active, onStopTurn, turn])

  return (
    <div className="group-replies group-turn-row" data-row-kind="turn">
      <div className="group-turn-stack">
        <article
          className="group-reply"
          data-turn-id={turn.id}
          data-turn-status={turn.status}
          data-group-turn-state={projection.status}
          aria-label={t('Reply from {name}', { name: turn.memberName })}
        >
          <div className="group-reply-head">
            <BotAvatar
              sprite={turn.avatarSprite}
              accent={turn.avatarAccent}
              shape={turn.avatarShape}
              color={turn.avatarColor}
              name={turn.memberName}
              role={turn.memberRole}
              seed={turn.memberId}
              variant="compact"
            />
            <span className="group-reply-name">{turn.memberName}</span>
            {turn.memberRole !== '' ? <span className="group-reply-role">{turn.memberRole}</span> : null}
            {turn.handoff === true && turn.parentMemberName !== undefined && turn.parentMemberName !== '' ? (
              <span className="group-reply-handoff" title={t('Hand-off from {name}', { name: turn.parentMemberName })}>
                ↪ {t('Hand-off from {name}', { name: turn.parentMemberName })}
              </span>
            ) : null}
            {turn.triggerKind === 'worker_report' ? (
              <span className="group-reply-handoff" data-group-worker-update="">
                {t('Worker update')}
              </span>
            ) : null}
            {turn.attempt > 1 ? (
              <span className="group-reply-handoff">{t('Attempt {count}', { count: turn.attempt })}</span>
            ) : null}
            <span className="group-reply-time">{groupTimeLabel(turn, projection, now, t)}</span>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t('Reply to {name}', { name: turn.memberName })}
              data-group-reply-turn={turn.id}
              onClick={() => onReplyToTurn(turn)}
            >
              {t('Reply')}
            </Button>
          </div>
          {projection.frozen || projection.source === 'reply' ? (
            <div className="group-turn-note" data-group-turn-frozen={projection.frozen ? 'true' : undefined}>
              {projection.frozen
                ? projection.frozenTruncated
                  ? t('Frozen snapshot (partial)')
                  : t('Frozen snapshot')
                : t('Seat session unavailable — showing the saved reply.')}
            </div>
          ) : null}
          <div className="group-turn-body">
            {projection.rows.length > 0 ? (
              <BotFileLinksContext.Provider value={links}>
                <div className="group-turn-rows">
                  {projection.rows.map((row) => (
                    <ChatRowView
                      key={row.id}
                      row={row}
                      attachmentPreviewPath={() => ''}
                      translate={t}
                      onOpenSubagent={onOpenAgent}
                      liveLine={projection.liveLine}
                      onStopTurn={ownedOnStop}
                      supportsTaskStop={seatsTaskStop}
                      stoppingKeys={stoppingKeys}
                      onStopTask={onStopTask}
                    />
                  ))}
                </div>
              </BotFileLinksContext.Provider>
            ) : null}
            <TurnStatusNote turn={turn} projection={projection} t={t} />
            {projection.status === 'failed' ? (
              <div className="mt-1.5">
                <Button size="xs" disabled={retrying} loading={retrying} onClick={() => onRetryTurn(turn)}>
                  {t('Retry')}
                </Button>
              </div>
            ) : null}
            {active && stopping ? (
              <div className="group-turn-state" role="status">{t('Stopping…')}</div>
            ) : null}
          </div>
          {handoffTo.length > 0 ? (
            <div className="group-turn-handoff" data-group-handoff-to={handoffTo.join(',')}>
              ↪ {t('Handed off to {names}', { names: handoffTo.join(', ') })}
            </div>
          ) : null}
          {receipts.length > 0 ? <GroupReceipts receipts={receipts} /> : null}
        </article>
      </div>
    </div>
  )
}, areTurnRowPropsEqual)

function groupTimeLabel(
  turn: BotGroupTurn,
  projection: GroupTurnProjection,
  now: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (projection.durationMs !== null && (projection.status === 'working' ||
    projection.status === 'waiting' || projection.status === 'compacting')) {
    const seconds = Math.max(0, Math.round(projection.durationMs / 1000))
    const minutes = Math.floor(seconds / 60)
    const rest = seconds % 60
    const time = minutes > 0 ? `${minutes}m ${String(rest).padStart(2, '0')}s` : `${rest}s`
    return t('Working · {time}', { time })
  }
  switch (projection.status) {
    case 'completed':
      return groupTurnTimeLabel(turn, now, t)
    case 'failed':
      return t('Failed')
    case 'stopped':
      return t('Stopped')
    case 'member_removed':
      return t('Member removed')
    case 'steered':
      return t('Steered')
    case 'removed_queue':
      return t('Removed')
    case 'waiting':
      return t('Waiting for you')
    case 'waiting_host':
      return t('Waiting for host')
    case 'paused':
      return t('Paused')
    case 'queued':
      return t('Queued')
    default:
      return groupTurnTimeLabel(turn, now, t)
  }
}

const GroupHandoffRow = memo(function GroupHandoffRow({ turn }: { turn: BotGroupTurn }) {
  const t = useT()
  if (turn.handoff !== true || turn.parentMemberName === undefined || turn.parentMemberName === '') return null
  return (
    <div className="group-replies group-handoff-row" data-row-kind="handoff">
      <div className="group-turn-stack">
        <div className="group-handoff-line" data-group-handoff-line={turn.id}>
          <span className="group-handoff-rule" aria-hidden="true" />
          <span className="group-handoff-label">
            ↪ <b>{turn.parentMemberName}</b> {t('asked')} <b>{turn.memberName}</b>{' '}
            <span className="group-handoff-via">{t('via @{name}', { name: turn.memberName })}</span>
          </span>
          <span className="group-handoff-rule rev" aria-hidden="true" />
        </div>
      </div>
    </div>
  )
})

const GroupWorkersRow = memo(function GroupWorkersRow({
  turn,
  stoppingWorkerId,
  onOpenWorker,
  onStopWorker,
}: {
  turn: BotGroupTurn
  stoppingWorkerId: string | null
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
}) {
  const workers = turn.workers ?? []
  if (workers.length === 0) return null
  return (
    <div className="group-replies group-workers-row" data-row-kind="workers">
      <div className="group-turn-stack">
        <GroupTurnWorkers
          workers={workers}
          onOpenWorker={onOpenWorker}
          onStopWorker={onStopWorker}
          stoppingWorkerId={stoppingWorkerId}
        />
      </div>
    </div>
  )
})

interface GroupPostBlockRowProps {
  post: BotGroupPost
  receipts: readonly BotGroupReceipt[]
  groupId: string
  members: readonly GroupMentionMember[]
  groupMembers: readonly BotGroupMember[]
}

function arePostBlockPropsEqual(
  previous: GroupPostBlockRowProps,
  next: GroupPostBlockRowProps,
): boolean {
  return previous.post === next.post &&
    previous.groupId === next.groupId &&
    previous.members === next.members &&
    previous.groupMembers === next.groupMembers &&
    groupReceiptsEqual(previous.receipts, next.receipts)
}

const GroupPostBlockRow = memo(function GroupPostBlockRow({
  post,
  receipts,
  groupId,
  members,
  groupMembers,
}: GroupPostBlockRowProps) {
  const t = useT()
  const unasked = post.unasked ?? post.turns.length === 0
  const authorMember = post.author === undefined
    ? undefined
    : groupMembers.find((member) => (
        member.botHostId === post.author?.hostId && member.botId === post.author?.botId
      ))
  return (
    <div data-row-kind="post">
      <GroupPostRow
        text={post.text}
        createdAt={post.createdAt}
        members={members}
        groupId={groupId}
        author={post.author}
        authorMember={authorMember}
        persistedAttachments={post.attachments ?? []}
      />
      {post.command !== undefined ? (
        <div className="group-command-chip" data-group-command={post.command.name}>
          /{post.command.name}
          {post.command.instructions !== undefined && post.command.instructions !== ''
            ? ` ${post.command.instructions}` : ''}
        </div>
      ) : null}
      {unasked ? (
        <p className="group-unasked" data-group-unasked="">
          {t('No bot was asked. Mention one with @Name or change Replies.')}
        </p>
      ) : null}
      {receipts.length > 0 ? <GroupReceipts receipts={receipts} /> : null}
    </div>
  )
}, arePostBlockPropsEqual)

type TranscriptRow =
  | { kind: 'post'; key: string; post: BotGroupPost; receipts: readonly BotGroupReceipt[] }
  | { kind: 'handoff'; key: string; turn: BotGroupTurn }
  | { kind: 'turn'; key: string; turn: BotGroupTurn; receipts: readonly BotGroupReceipt[] }
  | { kind: 'workers'; key: string; turn: BotGroupTurn }
  | { kind: 'optimistic'; key: string; post: BotGroupOptimisticPost }

function buildTranscriptRows(
  posts: readonly BotGroupPost[],
  optimisticPosts: readonly BotGroupOptimisticPost[],
): TranscriptRow[] {
  const receipts = indexGroupReceipts(posts)
  const rows: TranscriptRow[] = []
  for (const post of posts) {
    rows.push({
      kind: 'post',
      key: `post:${post.id}`,
      post,
      receipts: receipts.byPost.get(post.id) ?? EMPTY_GROUP_RECEIPTS,
    })
    for (const turn of post.turns) {
      if (turn.handoff === true && turn.parentMemberName !== undefined && turn.parentMemberName !== '') {
        rows.push({ kind: 'handoff', key: `handoff:${turn.id}`, turn })
      }
      rows.push({
        kind: 'turn',
        key: `turn:${turn.id}`,
        turn,
        receipts: receipts.byTurn.get(turn.id) ?? EMPTY_GROUP_RECEIPTS,
      })
      if ((turn.workers?.length ?? 0) > 0) {
        rows.push({ kind: 'workers', key: `workers:${turn.id}`, turn })
      }
    }
  }
  for (const post of optimisticPosts) {
    rows.push({ kind: 'optimistic', key: `optimistic:${post.id}`, post })
  }
  return rows
}

function estimateRowHeight(row: TranscriptRow | undefined): number {
  if (row === undefined) return 120
  switch (row.kind) {
    case 'post':
      return (row.post.author === undefined ? 84 : 130) + (row.receipts.length > 0 ? 26 : 0)
    case 'handoff':
      return 36
    case 'turn': {
      const reply = row.turn.replyText ?? row.turn.streamingText ?? ''
      return 150 + Math.min(360, Math.ceil(reply.length / 3)) + (row.receipts.length > 0 ? 26 : 0)
    }
    case 'workers':
      return 76 + (row.turn.workers?.length ?? 0) * 64
    case 'optimistic':
      return 84
  }
}

export function BotGroupTranscript({
  group,
  seats,
  optimisticPosts,
  retryingTurnId,
  stoppingTurnId = null,
  scrollElement = null,
  loadingEarlier = false,
  earlierError = null,
  onLoadEarlier,
  onRetryTurn,
  onStopTurn,
  onReplyToTurn,
  onRetryPost,
  onDiscardPost,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId = null,
  onOpenSubagent,
  turnRowsCache,
}: BotGroupTranscriptProps) {
  const t = useT()
  const localCacheRef = useRef<GroupTurnRowsCache | null>(null)
  if (turnRowsCache === undefined && localCacheRef.current === null) {
    localCacheRef.current = new GroupTurnRowsCache()
  }
  const rowsCache = turnRowsCache ?? localCacheRef.current ?? new GroupTurnRowsCache()
  const members = useMemo(() => groupMentionMembers(group), [group.members])
  const rows = useMemo(
    () => buildTranscriptRows(group.posts, optimisticPosts),
    [group.posts, optimisticPosts],
  )
  const selectionRootRef = useRef<HTMLDivElement | null>(null)
  const [selectedRowRange, setSelectedRowRange] = useState<{ start: number; end: number } | null>(null)
  // Without a laid-out viewport (tests, hidden panes) the virtualizer cannot
  // measure a window; fall back to inline rows rather than an empty timeline.
  const scrollRectHeight = scrollElement !== null && scrollElement !== undefined &&
    typeof scrollElement.getBoundingClientRect === 'function'
    ? scrollElement.getBoundingClientRect().height
    : 0
  const scrollClientHeight = scrollElement?.clientHeight ?? 0
  const virtual = scrollElement !== null && scrollElement !== undefined &&
    (scrollRectHeight > 0 || scrollClientHeight > 0)
  const rangeExtractor = useCallback((range: Parameters<typeof defaultRangeExtractor>[0]) => (
    pinSelectedRows(defaultRangeExtractor(range), selectedRowRange, rows.length)
  ), [rows.length, selectedRowRange])
  useEffect(() => {
    if (!virtual) {
      setSelectedRowRange(null)
      return
    }
    const updateSelectionRange = (): void => {
      const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
        setSelectedRowRange(null)
        return
      }
      const range = selection.getRangeAt(0)
      const next = selectionRowRange(
        selectionRootRef.current, range.startContainer, range.endContainer, rows.length,
      )
      setSelectedRowRange((current) => {
        if (next === null && current === null) return current
        if (next !== null && current !== null && next.start === current.start && next.end === current.end) {
          return current
        }
        return next
      })
    }
    document.addEventListener('selectionchange', updateSelectionRange)
    return () => document.removeEventListener('selectionchange', updateSelectionRange)
  }, [rows.length, virtual])
  useEffect(() => {
    setSelectedRowRange(null)
  }, [group.id])
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollElement ?? null,
    estimateSize: (index) => estimateRowHeight(rows[index]),
    getItemKey: (index) => rows[index]?.key ?? index,
    rangeExtractor,
    overscan: TIMELINE_OVERSCAN,
    enabled: virtual,
    useAnimationFrameWithResizeObserver: true,
    measureElement: (element) => {
      const rect = element.getBoundingClientRect()
      if (rect.height > 0) return rect.height
      const index = Number(element.getAttribute('data-index') ?? '')
      if (Number.isInteger(index) && index >= 0 && index < rows.length) {
        return estimateRowHeight(rows[index])
      }
      return 120
    },
  })
  const virtualItems = virtual ? virtualizer.getVirtualItems() : []
  const empty = rows.length === 0

  const renderRow = useCallback((row: TranscriptRow) => {
    switch (row.kind) {
      case 'post':
        return (
          <GroupPostBlockRow
            post={row.post}
            receipts={row.receipts}
            groupId={group.id}
            members={members}
            groupMembers={group.members}
          />
        )
      case 'handoff':
        return <GroupHandoffRow turn={row.turn} />
      case 'turn':
        return (
          <GroupTurnRow
            groupId={group.id}
            workspaceRoot={group.workspacePath}
            turn={row.turn}
            receipts={row.receipts}
            seat={seatViewFor(seats, row.turn.memberId)}
            retrying={retryingTurnId === row.turn.id}
            stopping={stoppingTurnId === row.turn.memberId}
            onRetryTurn={onRetryTurn}
            onStopTurn={onStopTurn}
            onReplyToTurn={onReplyToTurn}
            onOpenFileLink={onOpenFileLink}
            onRefuseFileLink={onRefuseFileLink}
            turnRowsCache={rowsCache}
            onOpenSubagent={onOpenSubagent}
          />
        )
      case 'workers':
        return (
          <GroupWorkersRow
            turn={row.turn}
            stoppingWorkerId={stoppingWorkerId}
            onOpenWorker={onOpenWorker}
            onStopWorker={onStopWorker}
          />
        )
      case 'optimistic':
        return (
          <GroupPostRow
            text={row.post.text}
            createdAt={row.post.createdAt}
            members={members}
            groupId={group.id}
            optimisticAttachments={row.post.attachments ?? []}
            pending={row.post.state !== 'failed' && row.post.state !== 'sending'
              ? true
              : row.post.state === 'sending'}
            failed={row.post.state === 'failed'}
            error={row.post.error}
            onRetry={onRetryPost === undefined ? undefined : () => onRetryPost(row.post)}
            onDiscard={onDiscardPost === undefined ? undefined : () => onDiscardPost(row.post)}
          />
        )
    }
  }, [
    group.id, group.members, group.workspacePath, members, onDiscardPost, onLoadEarlier,
    onOpenFileLink, onOpenSubagent, onOpenWorker, onRefuseFileLink, onReplyToTurn,
    onRetryPost, onRetryTurn, onStopTurn, onStopWorker, retryingTurnId, rowsCache, seats,
    stoppingTurnId, stoppingWorkerId,
  ])

  const showEarlier = group.hasEarlier === true || loadingEarlier || earlierError !== null
  return (
    <div ref={selectionRootRef} className="chat-transcript group-transcript" id="groupTranscript" aria-live="polite">
      {empty ? (
        <div className="chat-empty">
          <BotGroupFaces members={group.members} large />
          <h2>{t('Start the conversation in {name}', { name: group.name })}</h2>
          <p>{t('Mention a bot to wake it — @Name for one, @everyone for all.')}</p>
        </div>
      ) : null}
      {showEarlier ? (
        <div className="group-load-earlier" data-group-load-earlier="">
          {loadingEarlier ? (
            <span className="group-load-earlier-text">{t('Loading earlier…')}</span>
          ) : earlierError !== null ? (
            <>
              <span className="group-load-earlier-error" role="alert">{earlierError}</span>
              {onLoadEarlier !== undefined ? (
                <Button size="xs" onClick={onLoadEarlier}>{t('Retry')}</Button>
              ) : null}
            </>
          ) : (
            <Button size="xs" variant="ghost" onClick={onLoadEarlier}>
              {t('Load earlier messages')}
            </Button>
          )}
        </div>
      ) : null}
      {virtual ? (
        <div
          data-group-timeline=""
          style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}
        >
          {virtualItems.map((item) => {
            const row = rows[item.index]
            if (row === undefined) return null
            return (
              <div
                key={item.key}
                data-index={item.index}
                data-virtual-row={row.kind}
                ref={virtualizer.measureElement}
                className="group-virtual-row"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${Math.round(item.start)}px)`,
                }}
              >
                {renderRow(row)}
              </div>
            )
          })}
        </div>
      ) : (
        rows.map((row) => (
          <div key={row.key} className="group-virtual-row" data-virtual-row={row.kind}>
            {renderRow(row)}
          </div>
        ))
      )}
    </div>
  )
}

export function groupMentionMembers(group: Pick<BotGroup, 'members'>): Array<{ id: string; name: string }> {
  return group.members.map((member: BotGroupMember) => ({ id: member.id, name: member.name }))
}

export type { GroupTurnProjection }
