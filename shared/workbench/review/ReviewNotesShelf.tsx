import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { ApiError } from '@shared/client/api/client'
import type { GitStatus } from '@shared/client/types/git'
import type { ReviewThread } from '@shared/client/types/review'
import { Alert, Button, Dialog } from '@shared/ui'
import { useT } from '@shared/i18n'
import { CopyIcon, RemoveIcon, ReviewIcon } from '@shared/workbench/icons'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { FinishReviewDialog } from './FinishReviewDialog'
import { scopeForThread } from './review-files'
import { useHasReviewDrafts } from './review-draft-store'
import { revealReviewThread } from './review-reveal'
import { useOutdatedReviewThreadIds } from './review-outdated'
import { reviewCounts, threadState } from './review-state'
import {
  deleteReviewThread,
  refreshReviewNotes,
  resolveReviewThread,
  useReviewSnapshot,
} from './review-store'

export interface ReviewNotesShelfProps {
  identity: WorktreeTabIdentity
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  activeSessionId?: string | null
  status?: GitStatus | null
}

interface OpenFileGroup {
  path: string
  oldPath?: string
  hasPending: boolean
  threads: ReviewThread[]
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function latestCommentBody(thread: ReviewThread): string {
  return thread.comments[thread.comments.length - 1]?.body ?? thread.excerpt
}

function threadLineLabel(thread: ReviewThread, t: ReturnType<typeof useT>): string {
  if (thread.side === 'old') return t('removed L{line}', { line: thread.line })
  return `L${String(thread.line)}`
}

function stateLabel(thread: ReviewThread, t: ReturnType<typeof useT>): string {
  const state = threadState(thread)
  if (state === 'pending') return t('Pending review')
  if (state === 'sent') return t('Sent')
  return t('Resolved')
}

function escapeCopyValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
}

function formatThreadForCopy(thread: ReviewThread): string {
  const lines = [`File: ${thread.filePath}`, `Line: ${String(thread.line)}`]
  if (thread.excerpt.trim() !== '') lines.push(`Excerpt: ${thread.excerpt}`)
  for (const comment of thread.comments) {
    lines.push(`User comment: "${escapeCopyValue(comment.body)}"`)
  }
  return lines.join('\n')
}

function Chevron({ open }: { open: boolean }): ReactElement {
  return (
    <svg
      className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 ease-out ${open ? '' : '-rotate-90'}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

/**
 * Worktree review notes, docked at the top of Changes. It stays independent of
 * any closable editor tab and only appears once at least one thread exists.
 */
export function ReviewNotesShelf({
  identity,
  onOpenDiff,
  activeSessionId = null,
  status = null,
}: ReviewNotesShelfProps) {
  const t = useT()
  const snapshot = useReviewSnapshot(identity)
  const hasDrafts = useHasReviewDrafts()
  const [collapsed, setCollapsed] = useState(false)
  const [resolvedOpen, setResolvedOpen] = useState(false)
  const [outdatedOpen, setOutdatedOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [finishPendingCount, setFinishPendingCount] = useState(0)
  const [clearOpen, setClearOpen] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const outdatedIds = useOutdatedReviewThreadIds(identity, snapshot.threads, status)
  const actionableThreads = useMemo(
    () => snapshot.threads.filter((thread) => thread.resolvedAt !== undefined || !outdatedIds.has(thread.id)),
    [outdatedIds, snapshot.threads],
  )
  const counts = useMemo(() => reviewCounts(actionableThreads), [actionableThreads])

  const openGroups = useMemo<OpenFileGroup[]>(() => {
    const groups = new Map<string, OpenFileGroup>()
    for (const thread of actionableThreads) {
      if (thread.resolvedAt !== undefined) continue
      const existing = groups.get(thread.filePath)
      if (existing === undefined) {
        groups.set(thread.filePath, {
          path: thread.filePath,
          ...(thread.oldPath !== undefined ? { oldPath: thread.oldPath } : {}),
          hasPending: threadState(thread) === 'pending',
          threads: [thread],
        })
      } else {
        existing.threads.push(thread)
        if (threadState(thread) === 'pending') existing.hasPending = true
      }
    }
    const list = [...groups.values()]
    for (const group of list) {
      group.threads.sort((left, right) =>
        left.line - right.line || left.createdAt - right.createdAt)
    }
    return list.sort((left, right) => {
      if (left.hasPending !== right.hasPending) return left.hasPending ? -1 : 1
      return left.path.localeCompare(right.path)
    })
  }, [actionableThreads])

  const resolvedThreads = useMemo(
    () => snapshot.threads
      .filter((thread) => thread.resolvedAt !== undefined)
      .sort((left, right) =>
        left.filePath.localeCompare(right.filePath)
        || left.line - right.line
        || left.createdAt - right.createdAt),
    [snapshot.threads],
  )
  const outdatedThreads = useMemo(
    () => snapshot.threads
      .filter((thread) => thread.resolvedAt === undefined && outdatedIds.has(thread.id))
      .sort((left, right) =>
        left.filePath.localeCompare(right.filePath)
        || left.line - right.line
        || left.createdAt - right.createdAt),
    [outdatedIds, snapshot.threads],
  )

  function openThread(thread: ReviewThread): void {
    if (onOpenDiff === undefined) return
    onOpenDiff(identity, {
      from: '',
      to: '',
      scope: scopeForThread(status, thread),
      path: thread.filePath,
      ...(thread.oldPath !== undefined ? { oldPath: thread.oldPath } : {}),
    })
    revealReviewThread(thread.id, { expandResolved: thread.resolvedAt !== undefined })
  }

  function openGroup(group: OpenFileGroup): void {
    const first = group.threads[0]
    if (first === undefined) return
    openThread(first)
  }

  async function setResolved(thread: ReviewThread, resolved: boolean): Promise<void> {
    const key = `${resolved ? 'resolve' : 'reopen'}:${thread.id}`
    setBusyKey(key)
    setActionError(null)
    try {
      await resolveReviewThread(identity, thread.id, resolved)
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to update the thread.')))
    } finally {
      setBusyKey(null)
    }
  }

  async function removeThread(thread: ReviewThread): Promise<void> {
    setBusyKey(`delete:${thread.id}`)
    setActionError(null)
    try {
      await deleteReviewThread(identity, thread.id)
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to delete the thread.')))
    } finally {
      setBusyKey(null)
    }
  }

  async function clearAll(): Promise<void> {
    setBusyKey('clear')
    setActionError(null)
    try {
      for (const thread of [...snapshot.threads]) {
        await deleteReviewThread(identity, thread.id)
      }
      setClearOpen(false)
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to delete the thread.')))
      setClearOpen(false)
    } finally {
      setBusyKey(null)
    }
  }

  function openFinish(): void {
    setFinishPendingCount(counts.pendingComments)
    setFinishOpen(true)
  }

  async function copyAll(): Promise<void> {
    if (snapshot.threads.length === 0) return
    const ordered = [...snapshot.threads].sort((left, right) =>
      left.filePath.localeCompare(right.filePath)
      || left.line - right.line
      || left.createdAt - right.createdAt)
    const text = ordered.map(formatThreadForCopy).join('\n\n')
    setActionError(null)
    try {
      await navigator.clipboard.writeText(text)
      setNotice(t('Copied {count} notes', { count: ordered.length }))
    } catch {
      setActionError(t('Unable to copy notes to the clipboard.'))
    }
  }

  if (snapshot.threads.length === 0) {
    if (snapshot.error === null) return null
    return (
      <div className="shrink-0 border-b border-line px-3 py-2" data-review-shelf-error="">
        <div className="flex items-center gap-2">
          <Alert type="error" showIcon message={snapshot.error} className="min-w-0 flex-1" />
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void refreshReviewNotes(identity).catch(() => undefined)
            }}
          >
            {t('Retry')}
          </Button>
        </div>
      </div>
    )
  }

  const hasPending = counts.pendingComments > 0

  return (
    <section className="shrink-0 border-b border-line" data-review-shelf="">
      <div className="flex items-center gap-1 px-3 py-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-[11.5px] text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((current) => !current)}
        >
          <Chevron open={!collapsed} />
          <ReviewIcon className="h-3.5 w-3.5 shrink-0" />
          <span className="font-medium">{t('Notes')}</span>
          <span className="font-mono text-[10px] tabular-nums text-faint">
            {snapshot.threads.length}
          </span>
        </button>
        <button
          type="button"
          aria-label={t('Copy all notes')}
          title={t('Copy all notes')}
          disabled={busyKey !== null || hasDrafts}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => void copyAll()}
        >
          <CopyIcon />
        </button>
        <button
          type="button"
          aria-label={t('Clear all notes')}
          title={hasDrafts ? t('Save or discard your note edit first.') : t('Clear all notes')}
          disabled={busyKey !== null || hasDrafts}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-danger disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => setClearOpen(true)}
        >
          <RemoveIcon />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1 px-3 pb-2 text-[9.5px] text-muted">
        {counts.pendingThreads > 0 ? (
          <span className="rounded-full border border-warning/25 bg-warning/5 px-1.5 py-0.5 text-warning">
            {t('{count} pending', { count: counts.pendingThreads })}
          </span>
        ) : null}
        {counts.sentThreads > 0 ? (
          <span className="rounded-full border border-blue/20 bg-blue/5 px-1.5 py-0.5 text-blue">
            {t('{count} sent', { count: counts.sentThreads })}
          </span>
        ) : null}
        {counts.resolvedThreads > 0 ? (
          <span className="rounded-full border border-success/20 bg-success/5 px-1.5 py-0.5 text-success">
            {t('{count} resolved', { count: counts.resolvedThreads })}
          </span>
        ) : null}
        {outdatedThreads.length > 0 ? (
          <span className="rounded-full border border-line bg-panel-raised px-1.5 py-0.5 text-muted">
            {t('{count} outdated', { count: outdatedThreads.length })}
          </span>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="max-h-[220px] overflow-y-auto border-t border-line/70 px-3 py-2">
          {openGroups.length === 0 ? (
            <p className="py-1 text-[10.5px] text-muted">{t('No open threads')}</p>
          ) : (
            openGroups.map((group) => (
              <section key={group.path} className="border-b border-line/70 py-1.5 first:pt-0 last:border-b-0 last:pb-0">
                <button
                  type="button"
                  className="block min-w-0 max-w-full truncate text-left font-mono text-[10px] text-muted transition-colors hover:text-ink disabled:cursor-default disabled:hover:text-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  title={group.path}
                  disabled={onOpenDiff === undefined}
                  onClick={() => openGroup(group)}
                >
                  {group.path}
                </button>
                <div className="mt-1 space-y-1.5">
                  {group.threads.map((thread) => {
                    const state = threadState(thread)
                    const resolving = busyKey === `resolve:${thread.id}`
                    const deleting = busyKey === `delete:${thread.id}`
                    return (
                      <div
                        key={thread.id}
                        className={`rounded-md border border-line bg-canvas px-2 py-1 ${
                          state === 'pending'
                            ? 'border-l-2 border-l-warning'
                            : 'border-l-2 border-l-blue'
                        }`}
                        data-review-shelf-thread={thread.id}
                        data-review-shelf-status={state}
                      >
                        <button
                          type="button"
                          className="block w-full text-left disabled:cursor-default focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          disabled={onOpenDiff === undefined}
                          onClick={() => openThread(thread)}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[9.5px] text-muted">
                              {threadLineLabel(thread, t)}
                            </span>
                            <span className="min-w-0 flex-1" />
                            <span
                              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                                state === 'pending'
                                  ? 'bg-warning/10 text-warning'
                                  : 'bg-blue/10 text-blue'
                              }`}
                            >
                              {stateLabel(thread, t)}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink">
                            {latestCommentBody(thread)}
                          </p>
                        </button>
                        <div className="mt-1 flex items-center gap-3 text-[10.5px]">
                          {state === 'sent' ? (
                            <button
                              type="button"
                              className="text-success hover:underline disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                              disabled={busyKey !== null || hasDrafts}
                              onClick={() => void setResolved(thread, true)}
                            >
                              {resolving ? t('Resolving…') : t('Resolve')}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="text-muted hover:text-danger disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                            disabled={busyKey !== null || hasDrafts}
                            onClick={() => void removeThread(thread)}
                          >
                            {deleting ? t('Deleting…') : t('Delete')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))
          )}

          {resolvedThreads.length > 0 ? (
            <section className="mt-1.5 border-t border-line pt-1.5">
              <button
                type="button"
                className="flex w-full items-center gap-1 rounded-sm py-0.5 text-left text-[10.5px] text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                aria-expanded={resolvedOpen}
                onClick={() => setResolvedOpen((current) => !current)}
              >
                <Chevron open={resolvedOpen} />
                <span>{t('Resolved')}</span>
                <span className="font-mono text-[9.5px] text-faint">{resolvedThreads.length}</span>
              </button>
              {resolvedOpen ? (
                <div className="mt-1 space-y-1">
                  {resolvedThreads.map((thread) => {
                    const reopening = busyKey === `reopen:${thread.id}`
                    const deleting = busyKey === `delete:${thread.id}`
                    return (
                      <div key={thread.id} className="flex items-start gap-2 py-0.5 text-[10.5px]" data-review-shelf-resolved={thread.id}>
                        <span className="shrink-0 rounded-full bg-success/10 px-1.5 py-0.5 text-[9px] font-medium text-success">
                          {t('Resolved')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[9.5px] text-muted">
                            {thread.filePath} · {threadLineLabel(thread, t)}
                          </div>
                          <div className="line-clamp-2 text-[10.5px] leading-relaxed text-muted">
                            {latestCommentBody(thread)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="shrink-0 text-[10px] text-muted hover:text-ink disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          disabled={busyKey !== null || hasDrafts}
                          onClick={() => void setResolved(thread, false)}
                        >
                          {reopening ? t('Reopening…') : t('Reopen')}
                        </button>
                        <button
                          type="button"
                          className="shrink-0 text-[10px] text-muted hover:text-danger disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          disabled={busyKey !== null || hasDrafts}
                          onClick={() => void removeThread(thread)}
                        >
                          {deleting ? t('Deleting…') : t('Delete')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </section>
          ) : null}

          {outdatedThreads.length > 0 ? (
            <section className="mt-1.5 border-t border-line pt-1.5">
              <button
                type="button"
                className="flex w-full items-center gap-1 rounded-sm py-0.5 text-left text-[10.5px] text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                aria-expanded={outdatedOpen}
                onClick={() => setOutdatedOpen((current) => !current)}
              >
                <Chevron open={outdatedOpen} />
                <span>{t('Outdated')}</span>
                <span className="font-mono text-[9.5px] text-faint">{outdatedThreads.length}</span>
              </button>
              {outdatedOpen ? (
                <div className="mt-1 space-y-1">
                  {outdatedThreads.map((thread) => {
                    const resolving = busyKey === `resolve:${thread.id}`
                    const deleting = busyKey === `delete:${thread.id}`
                    return (
                      <div key={thread.id} className="flex items-start gap-2 py-0.5 text-[10.5px]" data-review-shelf-outdated={thread.id}>
                        <span className="shrink-0 rounded-full bg-panel-raised px-1.5 py-0.5 text-[9px] font-medium text-muted">
                          {t('Outdated')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[9.5px] text-muted">
                            {thread.filePath} · {threadLineLabel(thread, t)}
                          </div>
                          <div className="line-clamp-2 text-[10.5px] leading-relaxed text-muted">
                            {latestCommentBody(thread)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="shrink-0 text-[10px] text-muted hover:text-ink disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          disabled={busyKey !== null || hasDrafts}
                          onClick={() => void setResolved(thread, true)}
                        >
                          {resolving ? t('Resolving…') : t('Resolve')}
                        </button>
                        <button
                          type="button"
                          className="shrink-0 text-[10px] text-muted hover:text-danger disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          disabled={busyKey !== null || hasDrafts}
                          onClick={() => void removeThread(thread)}
                        >
                          {deleting ? t('Deleting…') : t('Delete')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {actionError !== null ? (
        <div className="border-t border-danger/30 bg-danger/5 px-3 py-1.5 text-[10.5px] text-danger">
          {actionError}
        </div>
      ) : null}
      {notice !== null ? (
        <div className="border-t border-line bg-canvas px-3 py-1.5 text-[10.5px] text-muted">
          {notice}
        </div>
      ) : null}

      <div className="border-t border-line px-3 py-2">
        {hasPending ? (
          <>
            <Button
              block
              size="sm"
              variant="primary"
              disabled={hasDrafts}
              title={hasDrafts ? t('Save or discard your note edit first.') : undefined}
              onClick={openFinish}
            >
              {t('Finish review')}
            </Button>
            <p className="mt-1.5 text-center text-[10px] leading-relaxed text-faint">
              {t('Nothing is sent until you confirm. Comments stay editable while pending.')}
            </p>
          </>
        ) : counts.openThreads > 0 ? (
          <p className="text-center text-[10px] leading-relaxed text-faint">
            {t('Resolve fixed threads, or reply in a diff to send a follow-up.')}
          </p>
        ) : resolvedThreads.length > 0 ? (
          <p className="text-center text-[10px] leading-relaxed text-faint">
            {t('All comments resolved · Ready to commit')}
          </p>
        ) : (
          <p className="text-center text-[10px] leading-relaxed text-faint">
            {t('No open threads')}
          </p>
        )}
      </div>

      <Dialog
        open={clearOpen}
        title={t('Clear all notes?')}
        description={t('This deletes every review thread in this worktree. This cannot be undone.')}
        onClose={() => {
          if (busyKey === null) setClearOpen(false)
        }}
        footer={(
          <>
            <Button variant="ghost" disabled={busyKey !== null || hasDrafts} onClick={() => setClearOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button
              variant="primary"
              tone="danger"
              loading={busyKey === 'clear'}
              disabled={busyKey !== null || hasDrafts}
              onClick={() => void clearAll()}
            >
              {t('Clear all notes')}
            </Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">
          {t('{count} threads will be removed from this worktree.', { count: snapshot.threads.length })}
        </p>
      </Dialog>

      <FinishReviewDialog
        open={finishOpen}
        identity={identity}
        threads={actionableThreads}
        preferredSessionId={activeSessionId}
        onClose={() => setFinishOpen(false)}
        onSent={({ target, queued }) => {
          setNotice(
            queued
              ? t('{count} comments queued for {target}.', {
                  count: finishPendingCount,
                  target: target.harnessLabel,
                })
              : t('{count} comments sent to {target}.', {
                  count: finishPendingCount,
                  target: target.harnessLabel,
                }),
          )
        }}
      />
    </section>
  )
}
