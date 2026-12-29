import { memo, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'

import { BotAvatar } from '@shared/bot/BotAvatar'
import { BotGroupFaces } from '@shared/bot/BotGroupFaces'
import { splitGroupMentions, type GroupMentionMember } from '@shared/bot/group-mentions'
import { botGroupImagePreviewPath } from '@shared/client/api/groups'
import type {
  BotGroup,
  BotGroupAttachment,
  BotGroupMember,
  BotGroupPost,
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
import { ChatMarkdownRowContext, chatMarkdownComponents } from '@shared/session/chat/transcript/actions/ChatCodeBlock'
import {
  BotChatAnchor,
  BotFileLinksContext,
  type BotFileLinksValue,
} from '@shared/session/chat/transcript/bot-file-links'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'
import { remarkBotFileLinks } from '@shared/markdown/remark-bot-file-links'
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
}

export interface BotGroupTranscriptProps {
  group: BotGroup
  now: number
  optimisticPosts: readonly BotGroupOptimisticPost[]
  retryingTurnId: string | null
  onRetryTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId?: string | null
}

function turnAvatarState(turn: BotGroupTurn): 'idle' | 'working' | 'needs' | 'stopped' {
  switch (turn.status) {
    case 'running':
    case 'delivering':
      return 'working'
    case 'waiting':
      return 'needs'
    case 'failed':
    case 'cancelled':
    case 'waiting_host':
      return 'stopped'
    default:
      return 'idle'
  }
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
  persistedAttachments = [],
  optimisticAttachments = [],
  pending = false,
}: {
  text: string
  createdAt: string
  members: readonly GroupMentionMember[]
  groupId: string
  persistedAttachments?: readonly BotGroupAttachment[]
  optimisticAttachments?: readonly OptimisticGroupAttachment[]
  pending?: boolean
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

  return (
    <div className={`chat-row chat-user${pending ? ' chat-pending' : ''}`} aria-busy={pending || undefined}>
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
        <time className="chat-message-time">{postTimeLabel(createdAt)}</time>
      </div>
    </div>
  )
}

const GroupReplyMarkdown = memo(function GroupReplyMarkdown({
  text,
  rowKey,
  links,
}: {
  text: string
  rowKey: string
  links: BotFileLinksValue
}) {
  const remarkPlugins = useMemo(() => [...markdownRemarkPlugins, remarkBotFileLinks], [])
  const components = useMemo<Components>(() => ({ ...chatMarkdownComponents, a: BotChatAnchor }), [])
  return (
    <BotFileLinksContext.Provider value={links}>
      <div className="chat-markdown">
        <ChatMarkdownRowContext.Provider value={rowKey}>
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={markdownRehypePlugins}
            components={components}
          >
            {text}
          </ReactMarkdown>
        </ChatMarkdownRowContext.Provider>
      </div>
    </BotFileLinksContext.Provider>
  )
})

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

function GroupTurnCard({
  turn,
  now,
  retrying,
  onRetryTurn,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
}: {
  turn: BotGroupTurn
  now: number
  retrying: boolean
  onRetryTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
}) {
  const t = useT()
  const links = useMemo<BotFileLinksValue>(() => ({
    openFile: (path: string) => onOpenFileLink(path, turn.memberId),
    refuse: onRefuseFileLink,
  }), [onOpenFileLink, onRefuseFileLink, turn.memberId])
  const reply = (turn.replyText ?? '').trim()
  const streaming = (turn.streamingText ?? '').trim()
  const handoffTo = turn.handoffTo ?? []
  const pendingKind = turn.pendingRequest?.kind
  return (
    <article
      className="group-reply"
      data-turn-id={turn.id}
      data-turn-status={turn.status}
      aria-label={t('Reply from {name}', { name: turn.memberName })}
    >
      <div className="group-reply-head">
        <BotAvatar
          shape={turn.avatarShape}
          color={turn.avatarColor}
          state={turnAvatarState(turn)}
          seed={turn.memberId}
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
        <span className="group-reply-time">{groupTurnTimeLabel(turn, now, t)}</span>
      </div>
      {turn.status === 'completed' ? (
        reply !== ''
          ? <GroupReplyMarkdown text={turn.replyText ?? ''} rowKey={turn.id} links={links} />
          : <p className="m-0 text-[11.5px] text-muted">{t('The member finished without a reply.')}</p>
      ) : null}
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
      {turn.status === 'running' || turn.status === 'delivering' ? (
        <>
          {streaming !== '' ? (
            <div className="group-reply-stream" data-group-streaming="">
              <GroupReplyMarkdown text={turn.streamingText ?? ''} rowKey={`${turn.id}:stream`} links={links} />
            </div>
          ) : null}
          <div className="group-turn-state" role="status">
            <span className="group-turn-dots" aria-hidden="true"><span /><span /><span /></span>
            {t('Working…')}
          </div>
        </>
      ) : null}
      {turn.status === 'queued' ? (
        <div className="group-turn-state">{t('Queued')}</div>
      ) : null}
      {turn.status === 'waiting_host' ? (
        <div className="group-turn-state">{t('Host offline — waiting to reconnect')}</div>
      ) : null}
      {turn.status === 'waiting' ? (
        <div className="group-turn-state" role="status">
          {pendingKind === 'question' ? t('Waiting for an answer') : t('Waiting for approval')}
        </div>
      ) : null}
      {turn.status === 'cancelled' ? (
        <div className="group-turn-state">
          {turn.error !== undefined && turn.error !== '' ? turn.error : t('Stopped')}
        </div>
      ) : null}
      {turn.status === 'failed' ? (
        <div>
          <div className="group-turn-error" role="alert">
            {turn.error !== undefined && turn.error !== '' ? turn.error : t('The member turn failed.')}
          </div>
          <div className="mt-1.5">
            <Button size="xs" disabled={retrying} loading={retrying} onClick={() => onRetryTurn(turn)}>
              {t('Retry')}
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  )
}

function GroupReceiptLine({ receipt }: { receipt: BotGroupReceipt }) {
  const t = useT()
  const label = receipt.kind === 'answer'
    ? t('{name} answered', { name: receipt.memberName })
    : t('{name} approval', { name: receipt.memberName })
  return (
    <div className="chat-receipt" data-receipt-id={receipt.id}>
      <span aria-hidden="true">✓</span>
      <span>{label}</span>
      {receipt.detail !== '' ? (<><span>·</span><span className="min-w-0 truncate" title={receipt.detail}>{receipt.detail}</span></>) : null}
      {receipt.decision !== '' ? (<><span>·</span><span>{receipt.decision}</span></>) : null}
      {receipt.actor !== '' ? <span className="chat-receipt-by">{receipt.actor}</span> : null}
    </div>
  )
}

function GroupPostBlock({
  post,
  groupId,
  members,
  now,
  retryingTurnId,
  onRetryTurn,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId,
}: {
  post: BotGroupPost
  groupId: string
  members: readonly GroupMentionMember[]
  now: number
  retryingTurnId: string | null
  onRetryTurn: (turn: BotGroupTurn) => void
  onOpenFileLink: (path: string, memberId?: string) => void
  onRefuseFileLink: (rawPath: string) => void
  onOpenWorker?: (worker: BotGroupWorker) => void
  onStopWorker?: (worker: BotGroupWorker) => void
  stoppingWorkerId: string | null
}) {
  const t = useT()
  const unasked = post.unasked ?? post.turns.length === 0
  return (
    <>
      <GroupPostRow
        text={post.text}
        createdAt={post.createdAt}
        members={members}
        groupId={groupId}
        persistedAttachments={post.attachments ?? []}
      />
      {unasked ? (
        <p className="group-unasked" data-group-unasked="">
          {t('No bot was asked. Mention one with @Name or change Replies.')}
        </p>
      ) : null}
      {post.turns.length > 0 || post.receipts.length > 0 ? (
        <div className="group-replies">
          {post.turns.map((turn) => (
            <GroupTurnCard
              key={turn.id}
              turn={turn}
              now={now}
              retrying={retryingTurnId === turn.id}
              onRetryTurn={onRetryTurn}
              onOpenFileLink={onOpenFileLink}
              onRefuseFileLink={onRefuseFileLink}
              onOpenWorker={onOpenWorker}
              onStopWorker={onStopWorker}
              stoppingWorkerId={stoppingWorkerId}
            />
          ))}
          {post.receipts.map((receipt) => <GroupReceiptLine key={receipt.id} receipt={receipt} />)}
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
  now,
  optimisticPosts,
  retryingTurnId,
  onRetryTurn,
  onOpenFileLink,
  onRefuseFileLink,
  onOpenWorker,
  onStopWorker,
  stoppingWorkerId = null,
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
          members={members}
          now={now}
          retryingTurnId={retryingTurnId}
          onRetryTurn={onRetryTurn}
          onOpenFileLink={onOpenFileLink}
          onRefuseFileLink={onRefuseFileLink}
          onOpenWorker={onOpenWorker}
          onStopWorker={onStopWorker}
          stoppingWorkerId={stoppingWorkerId}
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
          pending
        />
      ))}
    </div>
  )
}

// Members are only needed by the owner-post mention splitter; helper avoids
// threading the full member list through every row when groups are large.
export function groupMentionMembers(group: Pick<BotGroup, 'members'>): Array<{ id: string; name: string }> {
  return group.members.map((member: BotGroupMember) => ({ id: member.id, name: member.name }))
}
