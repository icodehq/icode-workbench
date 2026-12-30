import { useMemo, useState } from 'react'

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
import {
  projectGroupTurn,
  seatViewFor,
  type GroupSeatCollection,
  type GroupTurnProjection,
} from '@shared/group/group-view-model'
import { BotFileLinksContext, type BotFileLinksValue } from '@shared/session/chat/transcript/bot-file-links'
import { ChatRowView } from '@shared/session/chat/transcript/ChatRowView'
import { Badge, Button, Dialog } from '@shared/ui'
import { Copy, ImageOff } from '@shared/ui/icons'
import { useT } from '../i18n'
import { groupTurnTimeLabel } from './format'
import type { OptimisticGroupAttachment } from './optimistic-attachments'

export interface BotGroupOptimisticPost {
  id: string
  text: string
  createdAt: string
  attachments?: readonly OptimisticGroupAttachment[]
  attachmentIds?: readonly string[]
  state?: 'sending' | 'failed'
  error?: string
}

export interface BotGroupTranscriptProps {
  group: BotGroup
  seats?: GroupSeatCollection
  now: number
  optimisticPosts: readonly BotGroupOptimisticPost[]
  retryingTurnId: string | null
  stoppingTurnId?: string | null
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
}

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

function GroupPostRow({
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
}: {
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
}) {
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
}

function GroupTurnWorkers({
  workers,
  now,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
}: {
  workers: readonly BotGroupWorker[]
  now: number
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
}) {
  const t = useT()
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
}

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

function GroupTurnCard({
  turn,
  seat,
  projection,
  now,
  retrying,
  stopping,
  onRetryTurn,
  onStopTurn,
  onReplyToTurn,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
  onOpenSubagent,
}: {
  turn: BotGroupTurn
  seat: ReturnType<typeof seatViewFor>
  projection: GroupTurnProjection
  now: number
  retrying: boolean
  stopping: boolean
  onRetryTurn: (turn: BotGroupTurn) => void
  onStopTurn: (turn: BotGroupTurn) => void
  onReplyToTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
  onOpenSubagent?: (memberId: string, agentId: string) => void
}) {
  const t = useT()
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
      <GroupTurnWorkers
        workers={turn.workers ?? []}
        now={now}
        onOpenWorker={onOpenWorker}
        onStopWorker={onStopWorker}
        stoppingWorkerId={stoppingWorkerId}
      />
    </article>
  )
}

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

function GroupHandoffLine({ turn }: { turn: BotGroupTurn }) {
  const t = useT()
  if (turn.handoff !== true || turn.parentMemberName === undefined || turn.parentMemberName === '') return null
  return (
    <div className="group-handoff-line" data-group-handoff-line={turn.id}>
      <span className="group-handoff-rule" aria-hidden="true" />
      <span className="group-handoff-label">
        ↪ <b>{turn.parentMemberName}</b> {t('asked')} <b>{turn.memberName}</b>{' '}
        <span className="group-handoff-via">{t('via @{name}', { name: turn.memberName })}</span>
      </span>
      <span className="group-handoff-rule rev" aria-hidden="true" />
    </div>
  )
}

function GroupPostBlock({
  post,
  groupId,
  workspaceRoot,
  members,
  groupMembers,
  seats,
  now,
  retryingTurnId,
  stoppingTurnId,
  onRetryTurn,
  onStopTurn,
  onReplyToTurn,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
  onOpenSubagent,
}: {
  post: BotGroupPost
  groupId: string
  workspaceRoot: string
  members: readonly GroupMentionMember[]
  groupMembers: readonly BotGroupMember[]
  seats?: GroupSeatCollection
  now: number
  retryingTurnId: string | null
  stoppingTurnId: string | null
  onRetryTurn: (turn: BotGroupTurn) => void
  onStopTurn: (turn: BotGroupTurn) => void
  onReplyToTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
  onOpenSubagent?: (memberId: string, agentId: string) => void
}) {
  const t = useT()
  const unasked = post.unasked ?? post.turns.length === 0
  const receipts = post.receipts ?? []
  const authorMember = post.author === undefined
    ? undefined
    : groupMembers.find((member) => (
        member.botHostId === post.author?.hostId && member.botId === post.author?.botId
      ))
  return (
    <>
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
      {post.turns.length > 0 || receipts.length > 0 ? (
        <div className="group-replies">
          {post.turns.map((turn) => (
            <div key={turn.id} className="group-turn-stack">
              <GroupHandoffLine turn={turn} />
              <GroupTurnCard
                turn={turn}
                seat={seatViewFor(seats, turn.memberId)}
                projection={projectGroupTurn(turn, seatViewFor(seats, turn.memberId), now, workspaceRoot)}
                now={now}
                retrying={retryingTurnId === turn.id}
                stopping={stoppingTurnId === turn.memberId}
                onRetryTurn={onRetryTurn}
                onStopTurn={onStopTurn}
                onReplyToTurn={onReplyToTurn}
                onOpenFileLink={onOpenFileLink}
                onRefuseFileLink={onRefuseFileLink}
                onOpenWorker={onOpenWorker}
                onStopWorker={onStopWorker}
                stoppingWorkerId={stoppingWorkerId}
                onOpenSubagent={onOpenSubagent}
              />
            </div>
          ))}
          {post.handoffLimitReached ? (
            <div className="chat-receipt" data-tone="warning">
              <span aria-hidden="true">!</span>
              <span>{t('Hand-off limit reached')}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

export function BotGroupTranscript({
  group,
  seats,
  now,
  optimisticPosts,
  retryingTurnId,
  stoppingTurnId = null,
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
}: BotGroupTranscriptProps) {
  const t = useT()
  const members = useMemo(() => groupMentionMembers(group), [group])
  const empty = group.posts.length === 0 && optimisticPosts.length === 0
  return (
    <div className="chat-transcript group-transcript" id="groupTranscript" aria-live="polite">
      {empty ? (
        <div className="chat-empty">
          <BotGroupFaces members={group.members} large />
          <h2>{t('Start the conversation in {name}', { name: group.name })}</h2>
          <p>{t('Mention a bot to wake it — @Name for one, @everyone for all.')}</p>
        </div>
      ) : null}
      {group.posts.map((post) => (
        <GroupPostBlock
          key={post.id}
          post={post}
          groupId={group.id}
          workspaceRoot={group.workspacePath}
          members={members}
          groupMembers={group.members}
          seats={seats}
          now={now}
          retryingTurnId={retryingTurnId}
          stoppingTurnId={stoppingTurnId}
          onRetryTurn={onRetryTurn}
          onStopTurn={onStopTurn}
          onReplyToTurn={onReplyToTurn}
          onOpenFileLink={onOpenFileLink}
          onRefuseFileLink={onRefuseFileLink}
          onOpenWorker={onOpenWorker}
          onStopWorker={onStopWorker}
          stoppingWorkerId={stoppingWorkerId}
          onOpenSubagent={onOpenSubagent}
        />
      ))}
      {optimisticPosts.map((post) => (
        <GroupPostRow
          key={post.id}
          text={post.text}
          createdAt={post.createdAt}
          members={members}
          groupId={group.id}
          optimisticAttachments={post.attachments ?? []}
          pending={post.state !== 'failed' && post.state !== 'sending' ? true : post.state === 'sending'}
          failed={post.state === 'failed'}
          error={post.error}
          onRetry={onRetryPost === undefined ? undefined : () => onRetryPost(post)}
          onDiscard={onDiscardPost === undefined ? undefined : () => onDiscardPost(post)}
        />
      ))}
    </div>
  )
}

export function groupMentionMembers(group: Pick<BotGroup, 'members'>): Array<{ id: string; name: string }> {
  return group.members.map((member: BotGroupMember) => ({ id: member.id, name: member.name }))
}

export type { GroupTurnProjection }
