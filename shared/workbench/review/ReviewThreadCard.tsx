import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import type { ReviewComment, ReviewThread } from '@shared/client/types/review'
import { Button, Textarea } from '@shared/ui'
import { useT } from '@shared/i18n'
import {
  addReviewComment,
  deleteReviewThread,
  resolveReviewThread,
  updateReviewComment,
  type ReviewIdentity,
} from './review-store'
import { setReviewDraftDirty } from './review-draft-store'
import { latestThreadSent, threadState } from './review-state'

export interface ReviewThreadCardProps {
  identity: ReviewIdentity
  thread: ReviewThread
  /** The current diff no longer contains this thread's anchor. */
  outdated?: boolean
  className?: string
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function formatTime(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function commentState(thread: ReviewThread, comment: ReviewComment): 'pending' | 'sent' {
  return comment.sentAt === undefined && thread.resolvedAt === undefined ? 'pending' : 'sent'
}

export function ReviewThreadCard({ identity, thread, outdated = false, className = '' }: ReviewThreadCardProps) {
  const t = useT()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [replyOpen, setReplyOpen] = useState(false)
  const [replyDraft, setReplyDraft] = useState('')

  const state = threadState(thread)
  const pendingComments = thread.comments.filter((comment) => commentState(thread, comment) === 'pending')
  const latestSent = latestThreadSent(thread)
  const editingComment = editingId === null
    ? undefined
    : thread.comments.find((comment) => comment.id === editingId)
  const editDirty = editingId !== null
    && editDraft.trim() !== (editingComment?.body ?? '').trim()
  const replyDirty = replyOpen && replyDraft.trim() !== ''
  const dirtyDraft = editDirty || replyDirty

  useEffect(() => {
    const key = `edit:${thread.id}`
    setReviewDraftDirty(key, editDirty)
    return () => setReviewDraftDirty(key, false)
  }, [editDirty, thread.id])

  useEffect(() => {
    const key = `reply:${thread.id}`
    setReviewDraftDirty(key, replyDirty)
    return () => setReviewDraftDirty(key, false)
  }, [replyDirty, thread.id])

  // A thread that leaves pending/sent under an open editor (send/resolve from
  // another view) closes the editor instead of leaving a stale draft around.
  useEffect(() => {
    if (state === 'resolved' || state === 'sent') {
      setEditingId(null)
      setEditDraft('')
      setReplyOpen(false)
      setReplyDraft('')
    }
  }, [state])

  let statusLabel = t('Pending review')
  let statusClass = 'bg-warning/10 text-warning'
  if (state === 'resolved') {
    statusLabel = t('Resolved')
    statusClass = 'bg-success/10 text-success'
  } else if (state === 'pending') {
    statusLabel = t('Pending review')
    statusClass = 'bg-warning/10 text-warning'
  } else if (outdated) {
    statusLabel = t('Outdated')
    statusClass = 'bg-panel-raised text-muted'
  } else if (state === 'sent') {
    statusLabel = latestSent?.label !== undefined && latestSent.label !== ''
      ? t('Sent to {target}', { target: latestSent.label })
      : t('Sent')
    statusClass = 'bg-blue/10 text-blue'
  }

  const cardClass = state === 'pending'
    ? 'border-warning/35'
    : outdated
      ? 'border-dashed border-line-strong bg-canvas'
      : state === 'sent'
        ? 'border-blue/25'
        : 'border-line'
  const lineLabel = thread.side === 'old'
    ? t('Removed line {line}', { line: thread.line })
    : t('Line {line}', { line: thread.line })

  function beginEdit(comment: ReviewComment): void {
    setEditingId(comment.id)
    setEditDraft(comment.body)
    setError(null)
  }

  async function saveEdit(commentId: string): Promise<void> {
    const body = editDraft.trim()
    if (body === '') return
    setBusy(`edit:${commentId}`)
    setError(null)
    try {
      await updateReviewComment(identity, thread.id, commentId, body)
      setEditingId(null)
      setEditDraft('')
    } catch (cause) {
      setError(errorText(cause, t('Unable to update the comment.')))
    } finally {
      setBusy(null)
    }
  }

  async function remove(): Promise<void> {
    setBusy('delete')
    setError(null)
    try {
      await deleteReviewThread(identity, thread.id)
    } catch (cause) {
      setError(errorText(cause, t('Unable to delete the thread.')))
      setBusy(null)
    }
  }

  async function resolve(): Promise<void> {
    setBusy('resolve')
    setError(null)
    try {
      await resolveReviewThread(identity, thread.id, true)
    } catch (cause) {
      setError(errorText(cause, t('Unable to resolve the thread.')))
    } finally {
      setBusy(null)
    }
  }

  async function reopen(): Promise<void> {
    setBusy('reopen')
    setError(null)
    try {
      await resolveReviewThread(identity, thread.id, false)
    } catch (cause) {
      setError(errorText(cause, t('Unable to reopen the thread.')))
    } finally {
      setBusy(null)
    }
  }

  async function submitReply(): Promise<void> {
    const body = replyDraft.trim()
    if (body === '') return
    setBusy('reply')
    setError(null)
    try {
      await addReviewComment(identity, thread.id, body)
      setReplyDraft('')
      setReplyOpen(false)
    } catch (cause) {
      setError(errorText(cause, t('Unable to add the reply.')))
    } finally {
      setBusy(null)
    }
  }

  return (
    <article
      className={`rounded-md border bg-panel font-sans text-[11.5px] leading-snug text-ink ${cardClass} ${className}`}
      data-review-thread={thread.id}
      data-review-status={state}
    >
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2 text-[10.5px] text-muted">
        <span className="font-medium text-ink">{t('You')}</span>
        <span>·</span>
        <span>{formatTime(thread.createdAt)}</span>
        <span>·</span>
        <span className="font-mono text-[10px]">{lineLabel}</span>
        <span className="min-w-0 flex-1" />
        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${statusClass}`}>
          {statusLabel}
        </span>
      </div>

      {outdated && state !== 'pending' ? (
        <div className="mx-2.5 mt-1.5 border-l-2 border-line-strong bg-panel-raised px-2 py-1 font-mono text-[10px] text-muted">
          <div className="text-[9.5px] text-faint">{t('Originally on line {line}', { line: thread.line })}</div>
          {thread.excerpt !== '' ? <div className="mt-0.5 whitespace-pre-wrap break-all">{thread.excerpt}</div> : null}
        </div>
      ) : null}

      <div className="space-y-1.5 px-2.5 pb-1 pt-1.5">
        {thread.comments.map((comment) => {
          const editing = editingId === comment.id
          const pending = commentState(thread, comment) === 'pending'
          return (
            <div key={comment.id} data-review-comment={comment.id}>
              {editing ? (
                <div>
                  <Textarea
                    autoSize={{ minRows: 2, maxRows: 8 }}
                    value={editDraft}
                    maxLength={2000}
                    onChange={(event) => setEditDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                        event.preventDefault()
                        void saveEdit(comment.id)
                      }
                      if (event.key === 'Escape') {
                        setEditingId(null)
                        setEditDraft('')
                      }
                    }}
                    aria-label={t('Edit review comment')}
                    className="rounded border border-line bg-panel px-2 py-1.5 text-[11.5px]"
                    autoFocus
                  />
                  <div className="mt-1 flex items-center justify-end gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => {
                        setEditingId(null)
                        setEditDraft('')
                      }}
                    >
                      {t('Cancel')}
                    </Button>
                    <Button
                      size="xs"
                      variant="primary"
                      loading={busy === `edit:${comment.id}`}
                      disabled={editDraft.trim() === '' || busy !== null}
                      onClick={() => void saveEdit(comment.id)}
                    >
                      {t('Save')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11.5px] leading-relaxed">
                    {comment.body}
                  </p>
                  {pending ? (
                    <button
                      type="button"
                      className="shrink-0 text-[10.5px] text-muted hover:text-ink disabled:opacity-40"
                      disabled={busy !== null || (editingId !== null && editingId !== comment.id)}
                      onClick={() => beginEdit(comment)}
                    >
                      {t('Edit')}
                    </button>
                  ) : null}
                </div>
              )}
              {comment.sentAt !== undefined && comment.sentToLabel !== undefined && comment.sentToLabel !== '' ? (
                <div className="mt-0.5 text-[9.5px] text-faint">
                  {t('Sent to {target}', { target: comment.sentToLabel })}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      {replyOpen ? (
        <div className="px-2.5 pb-2">
          <Textarea
            autoSize={{ minRows: 2, maxRows: 8 }}
            value={replyDraft}
            maxLength={2000}
            onChange={(event) => setReplyDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                void submitReply()
              }
              if (event.key === 'Escape') {
                setReplyOpen(false)
                setReplyDraft('')
              }
            }}
            placeholder={t('Reply to this thread…')}
            aria-label={t('Reply to review thread')}
            className="rounded border border-line bg-panel px-2 py-1.5 text-[11.5px]"
            autoFocus
          />
          <div className="mt-1 flex items-center justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => {
                setReplyOpen(false)
                setReplyDraft('')
              }}
            >
              {t('Cancel')}
            </Button>
            <Button
              size="xs"
              variant="primary"
              loading={busy === 'reply'}
              disabled={replyDraft.trim() === '' || busy !== null}
              onClick={() => void submitReply()}
            >
              {t('Reply')}
            </Button>
          </div>
        </div>
      ) : null}

      {error !== null ? (
        <div className="px-2.5 pb-1.5 text-[10.5px] text-danger">{error}</div>
      ) : null}

      <div className="flex items-center gap-3 px-2.5 pb-2 text-[11px]">
        {state === 'pending' ? (
          <>
            <button
              type="button"
              className="text-muted hover:text-danger disabled:opacity-40"
              disabled={busy !== null || dirtyDraft}
              onClick={() => void remove()}
            >
              {busy === 'delete' ? t('Deleting…') : t('Delete')}
            </button>
            {pendingComments.length > 0 ? (
              <span className="text-[10px] text-faint">
                {pendingComments.length === 1
                  ? t('1 comment in pending review')
                  : t('{count} comments in pending review', { count: pendingComments.length })}
              </span>
            ) : null}
          </>
        ) : null}
        {state === 'sent' ? (
          <>
            {!replyOpen ? (
              <button
                type="button"
                className="text-blue hover:underline disabled:opacity-40"
                disabled={busy !== null || dirtyDraft}
                onClick={() => setReplyOpen(true)}
              >
                {t('Reply')}
              </button>
            ) : null}
            <button
              type="button"
              className="text-success hover:underline disabled:opacity-40"
              disabled={busy !== null || dirtyDraft}
              onClick={() => void resolve()}
            >
              {busy === 'resolve' ? t('Resolving…') : t('Resolve')}
            </button>
          </>
        ) : null}
        {state === 'resolved' ? (
          <button
            type="button"
            className="text-muted hover:text-ink disabled:opacity-40"
            disabled={busy !== null || dirtyDraft}
            onClick={() => void reopen()}
          >
            {busy === 'reopen' ? t('Reopening…') : t('Reopen')}
          </button>
        ) : null}
      </div>
    </article>
  )
}
