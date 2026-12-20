import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { promptSession } from '@shared/client/api/chat'
import { sendTerminalPrompt } from '@shared/client/api/review'
import { listSessions } from '@shared/client/api/sessions'
import type { ReviewThread } from '@shared/client/types/review'
import { Button, Dialog, Textarea } from '@shared/ui'
import { HarnessAvatar } from '@shared/workbench/harness-avatar'
import { useT } from '@shared/i18n'
import {
  markReviewCommentsSent,
  refreshReviewNotes,
  type ReviewIdentity,
} from './review-store'
import { collectPendingReview, pendingReviewComments } from './review-state'
import { formatReviewPrompt } from './review-prompt'
import {
  deriveReviewTargets,
  pickDefaultReviewTarget,
  type ReviewTarget,
} from './review-targets'

export interface FinishReviewDialogProps {
  open: boolean
  identity: ReviewIdentity
  threads: readonly ReviewThread[]
  preferredSessionId?: string | null
  totalFiles?: number
  onClose: () => void
  onSent?: (result: { target: ReviewTarget; queued: boolean }) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

export function FinishReviewDialog({
  open,
  identity,
  threads,
  preferredSessionId = null,
  totalFiles,
  onClose,
  onSent,
}: FinishReviewDialogProps) {
  const t = useT()
  const [summary, setSummary] = useState('')
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [targets, setTargets] = useState<ReviewTarget[]>([])
  const [targetsLoading, setTargetsLoading] = useState(false)
  const [targetsError, setTargetsError] = useState<string | null>(null)
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null)
  const [showTargets, setShowTargets] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [delivered, setDelivered] = useState(false)

  const pending = useMemo(() => collectPendingReview(threads), [threads])
  const pendingThreads = useMemo(
    () =>
      threads
        .filter((thread) => pendingReviewComments(thread).length > 0)
        .sort((left, right) =>
          left.filePath.localeCompare(right.filePath) || left.line - right.line),
    [threads],
  )
  const fileCount = useMemo(
    () => new Set(pendingThreads.map((thread) => thread.filePath)).size,
    [pendingThreads],
  )

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setSummary('')
    setTargets([])
    setTargetsLoading(true)
    setTargetsError(null)
    setSelectedTargetId(null)
    setShowTargets(false)
    setSending(false)
    setError(null)
    setDelivered(false)
    setSessionsLoaded(false)
    void listSessions(identity.hostId, identity.worktreeId)
      .then((result) => {
        if (cancelled) return
        const nextTargets = deriveReviewTargets(result.sessions)
        const preferred = pickDefaultReviewTarget(nextTargets, preferredSessionId)
        setTargets(nextTargets)
        setSelectedTargetId(preferred?.session.id ?? null)
        setSessionsLoaded(true)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setTargetsError(errorText(cause, t('Unable to load agents for this worktree.')))
        setSessionsLoaded(true)
      })
      .finally(() => {
        if (!cancelled) setTargetsLoading(false)
      })
    return () => {
      cancelled = true
    }
    // preferredSessionId is only an initial hint when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, identity.hostId, identity.worktreeId])

  const selectedTarget = useMemo(() => {
    if (selectedTargetId !== null) {
      const match = targets.find((target) => target.session.id === selectedTargetId)
      if (match !== undefined) return match
    }
    return pickDefaultReviewTarget(targets, preferredSessionId)
  }, [preferredSessionId, selectedTargetId, targets])

  function targetStatusLabel(target: ReviewTarget): string {
    switch (target.status) {
      case 'queued':
        return t('Working · will queue')
      case 'busy':
        return target.disabledReason !== undefined ? t(target.disabledReason) : t('Agent is working')
      case 'needs-input':
        return target.disabledReason !== undefined ? t(target.disabledReason) : t('Needs your input')
      case 'starting':
        return target.disabledReason !== undefined ? t(target.disabledReason) : t('Starting')
      default:
        return t('Idle')
    }
  }

  const canSend = pending.commentIds.length > 0
    && selectedTarget !== null
    && selectedTarget.sendable
    && !targetsLoading
    && !sending
    && !delivered

  async function send(): Promise<void> {
    if (!canSend || selectedTarget === null) return
    const prompt = formatReviewPrompt({ threads, summary })
    if (prompt.trim() === '') {
      setError(t('There are no pending comments to send.'))
      return
    }
    const batch = pending
    const target = selectedTarget
    setSending(true)
    setError(null)
    try {
      let queued = false
      if (target.kind === 'chat') {
        const result = await promptSession(
          identity.hostId,
          target.session.id,
          prompt,
          [],
          { delivery: 'queue-if-active' },
        )
        queued = result.queued === true
      } else {
        const result = await sendTerminalPrompt(identity.hostId, target.session.id, prompt)
        if (result.status === 'partial' || (result.pasted && !result.submitted)) {
          setError(t('Notes were pasted into {target}, but not submitted. Check the terminal and press Enter.', {
            target: target.harnessLabel,
          }))
          setSending(false)
          return
        }
        if (result.status !== 'sent' && result.status !== 'pasted') {
          setError(t('{target} did not accept the notes.', { target: target.harnessLabel }))
          setSending(false)
          return
        }
      }
      try {
        await markReviewCommentsSent(
          identity,
          batch.commentIds,
          target.session.id,
          target.harnessLabel,
        )
      } catch {
        setDelivered(true)
        setSending(false)
        setError(t(
          'Notes were sent to {target}, but the review state could not be saved. Refresh review notes before sending again.',
          { target: target.harnessLabel },
        ))
        void refreshReviewNotes(identity).catch(() => undefined)
        return
      }
      onSent?.({ target, queued })
      onClose()
    } catch (cause) {
      setError(errorText(cause, t('Unable to send the review.')))
      setSending(false)
    }
  }

  const footer = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={sending}>
        {delivered ? t('Close') : t('Cancel')}
      </Button>
      <Button
        variant="primary"
        loading={sending}
        disabled={!canSend}
        onClick={() => void send()}
      >
        {t('Request changes')}
      </Button>
    </>
  )

  const pendingCount = pending.commentIds.length
  const spread = totalFiles !== undefined && totalFiles > fileCount
  const description = pendingCount === 0
    ? t('No pending comments.')
    : pendingCount === 1
      ? spread
        ? t('1 comment in {files} of {total} files', { files: fileCount, total: totalFiles })
        : t('1 comment in 1 file')
      : spread
        ? t('{count} comments in {files} of {total} files', {
            count: pendingCount,
            files: fileCount,
            total: totalFiles,
          })
        : fileCount === 1
          ? t('{count} comments in 1 file', { count: pendingCount })
          : t('{count} comments in {files} files', {
              count: pendingCount,
              files: fileCount,
            })

  return (
    <Dialog
      open={open}
      title={t('Finish review')}
      description={description}
      onClose={() => {
        if (!sending) onClose()
      }}
      footer={footer}
    >
      <div className="space-y-3">
        <div>
          <label htmlFor="review-finish-summary" className="mb-1.5 block text-[11px] font-medium text-muted">
            {t('Summary for the agent (optional)')}
          </label>
          <Textarea
            id="review-finish-summary"
            autoSize={{ minRows: 2, maxRows: 6 }}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder={t('Overall direction, if the line comments need extra context…')}
            className="text-[11.5px]"
          />
        </div>

        <div>
          <div className="mb-1.5 text-[11px] font-medium text-muted">{t('Send to')}</div>
          {targetsLoading ? (
            <div className="rounded-md border border-line bg-canvas px-3 py-2 text-[11.5px] text-muted">
              {t('Loading agents…')}
            </div>
          ) : targetsError !== null ? (
            <div className="rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-[11.5px] text-danger">
              {targetsError}
            </div>
          ) : selectedTarget === null ? (
            <div className="rounded-md border border-line bg-canvas px-3 py-2 text-[11.5px] text-muted">
              {sessionsLoaded
                ? t('No running agent in this worktree. Start an agent session, then finish the review.')
                : t('No agent available.')}
            </div>
          ) : (
            <div className="rounded-md border border-line bg-canvas">
              <div className="flex items-center gap-2 px-2.5 py-2">
                <HarnessAvatar harness={selectedTarget.session.harness} size={22} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-medium text-ink">
                    {selectedTarget.harnessLabel}
                  </div>
                  <div className="truncate text-[10.5px] text-muted">
                    {selectedTarget.kind === 'chat' ? t('chat') : t('terminal')}
                    {' · '}
                    {targetStatusLabel(selectedTarget)}
                    {' · '}
                    {selectedTarget.title}
                  </div>
                </div>
                {targets.length > 1 ? (
                  <button
                    type="button"
                    className="shrink-0 text-[11px] text-muted hover:text-ink"
                    onClick={() => setShowTargets((current) => !current)}
                  >
                    {showTargets ? t('Done') : t('Change')}
                  </button>
                ) : null}
              </div>
              {showTargets ? (
                <div className="border-t border-line p-1">
                  {targets.map((target) => {
                    const selected = target.session.id === selectedTarget.session.id
                    return (
                      <button
                        key={target.session.id}
                        type="button"
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${
                          selected ? 'bg-panel-raised' : 'hover:bg-panel-raised/70'
                        }`}
                        onClick={() => {
                          setSelectedTargetId(target.session.id)
                          setShowTargets(false)
                        }}
                      >
                        <HarnessAvatar harness={target.session.harness} size={18} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11.5px] text-ink">
                            {target.harnessLabel} · {target.title}
                          </span>
                          <span className={`block truncate text-[10px] ${
                            target.sendable ? 'text-muted' : 'text-warning'
                          }`}>
                            {target.kind === 'chat' ? t('chat') : t('terminal')}
                            {' · '}
                            {targetStatusLabel(target)}
                          </span>
                        </span>
                        {selected ? <span className="shrink-0 text-[10px] text-muted">{t('Selected')}</span> : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {pendingThreads.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-line">
            {pendingThreads.map((thread) => {
              const pendingComments = pendingReviewComments(thread)
              return (
                <div key={thread.id}>
                  <div className="flex items-center gap-2 border-b border-line bg-canvas px-2.5 py-1 font-mono text-[10px] text-muted">
                    <span className="min-w-0 flex-1 truncate">{thread.filePath}</span>
                    <span>{pendingComments.length}</span>
                  </div>
                  {pendingComments.map((comment) => (
                    <div key={comment.id} className="flex items-center gap-2 border-b border-line px-2.5 py-1.5 text-[11px] last:border-b-0">
                      <span className="shrink-0 rounded-full bg-warning/10 px-1.5 py-0.5 text-[9.5px] font-medium text-warning">
                        {t('Pending')}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted">
                        {thread.side === 'old'
                          ? t('removed L{line}', { line: thread.line })
                          : `L${String(thread.line)}`}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ink" title={comment.body}>
                        {comment.body}
                      </span>
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        ) : null}

        {error !== null ? (
          <div className="rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-[11px] leading-relaxed text-danger">
            {error}
          </div>
        ) : null}

        <p className="text-[10.5px] leading-relaxed text-faint">
          {t('One prompt includes every pending comment, grouped by file. The threads stay here for re-review.')}
        </p>
      </div>
    </Dialog>
  )
}
