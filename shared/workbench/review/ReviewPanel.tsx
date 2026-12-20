import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import type { GitStatusEntry, GitStatusKind } from '@shared/client/types/git'
import type { ReviewThread } from '@shared/client/types/review'
import { Alert, Button } from '@shared/ui'
import { BranchIcon } from '@shared/workbench/icons'
import { useWorktreeStatus } from '@shared/workbench/worktree-status-store'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { useT } from '@shared/i18n'
import { FinishReviewDialog } from './FinishReviewDialog'
import {
  refreshReviewNotes,
  resolveReviewThread,
  useReviewSnapshot,
} from './review-store'
import {
  latestThreadSent,
  reviewCounts,
  threadState,
  type ReviewThreadState,
} from './review-state'
import type { ReviewScope } from '@shared/client/types/review'

export interface ReviewPanelProps {
  identity: WorktreeTabIdentity
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  onReviewAll?: (identity: WorktreeTabIdentity) => void
  activeSessionId?: string | null
}

interface FileRow {
  path: string
  oldPath?: string
  scope?: ReviewScope
  status?: GitStatusKind
  entries: GitStatusEntry[]
  threads: ReviewThread[]
}

function scopeForArea(area: GitStatusEntry['area']): ReviewScope {
  switch (area) {
    case 'conflicted':
      return 'conflict'
    case 'staged':
      return 'staged'
    case 'untracked':
      return 'untracked'
    default:
      return 'unstaged'
  }
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function threadLineLabel(thread: ReviewThread, t: ReturnType<typeof useT>): string {
  if (thread.side === 'old') return t('removed L{line}', { line: thread.line })
  return `L${String(thread.line)}`
}

function stateLabel(thread: ReviewThread, t: ReturnType<typeof useT>): string {
  const state = threadState(thread)
  if (state === 'resolved') return t('Resolved')
  if (state === 'pending') return t('Pending review')
  const sent = latestThreadSent(thread)
  if (sent?.label !== undefined && sent.label !== '') return t('Sent to {target}', { target: sent.label })
  return t('Sent')
}

function stateClass(state: ReviewThreadState): string {
  if (state === 'pending') return 'bg-warning/10 text-warning'
  if (state === 'sent') return 'bg-blue/10 text-blue'
  return 'bg-success/10 text-success'
}

export function ReviewPanel({
  identity,
  onOpenDiff,
  onReviewAll,
  activeSessionId = null,
}: ReviewPanelProps) {
  const t = useT()
  const snapshot = useReviewSnapshot(identity)
  const statusSnapshot = useWorktreeStatus(identity, { includeStats: true, refreshOnMount: true })
  const status = statusSnapshot.status
  const [finishOpen, setFinishOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const counts = useMemo(() => reviewCounts(snapshot.threads), [snapshot.threads])
  const resolvedThreads = useMemo(
    () => snapshot.threads
      .filter((thread) => thread.resolvedAt !== undefined)
      .sort((left, right) =>
        left.filePath.localeCompare(right.filePath) || left.line - right.line),
    [snapshot.threads],
  )

  const fileRows = useMemo<FileRow[]>(() => {
    const rows = new Map<string, FileRow>()
    const addEntry = (entry: GitStatusEntry): void => {
      const existing = rows.get(entry.path)
      if (existing === undefined) {
        rows.set(entry.path, {
          path: entry.path,
          ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
          status: entry.status,
          entries: [entry],
          threads: [],
        })
      } else {
        existing.entries.push(entry)
      }
    }
    if (status !== null) {
      for (const entry of status.conflicted) addEntry(entry)
      for (const entry of status.unstaged) addEntry(entry)
      for (const entry of status.staged) addEntry(entry)
      for (const entry of status.untracked) addEntry(entry)
    }
    for (const thread of snapshot.threads) {
      const existing = rows.get(thread.filePath)
      if (existing === undefined) {
        rows.set(thread.filePath, {
          path: thread.filePath,
          ...(thread.oldPath !== undefined ? { oldPath: thread.oldPath } : {}),
          scope: thread.scope,
          entries: [],
          threads: [thread],
        })
      } else {
        existing.threads.push(thread)
      }
    }
    const list = [...rows.values()]
    for (const row of list) {
      row.threads.sort((left, right) => left.line - right.line)
      const threadScope = row.threads[0]?.scope
      if (threadScope !== undefined) row.scope = threadScope
      else {
        const entry = row.entries[0]
        if (entry !== undefined) row.scope = scopeForArea(entry.area)
      }
    }
    return list.sort((left, right) => {
      const leftOpen = left.threads.filter((thread) => thread.resolvedAt === undefined).length
      const rightOpen = right.threads.filter((thread) => thread.resolvedAt === undefined).length
      if ((leftOpen > 0) !== (rightOpen > 0)) return leftOpen > 0 ? -1 : 1
      return left.path.localeCompare(right.path)
    })
  }, [snapshot.threads, status])

  function openFile(row: FileRow): void {
    if (onOpenDiff !== undefined && row.scope !== undefined) {
      onOpenDiff(identity, {
        from: '',
        to: '',
        scope: row.scope,
        path: row.path,
        ...(row.oldPath !== undefined ? { oldPath: row.oldPath } : {}),
      })
    }
  }

  async function resolve(thread: ReviewThread, resolved: boolean): Promise<void> {
    setBusyId(thread.id)
    setActionError(null)
    try {
      await resolveReviewThread(identity, thread.id, resolved)
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to update the thread.')))
    } finally {
      setBusyId(null)
    }
  }

  const loaded = snapshot.loaded
  const loading = snapshot.loading && !loaded

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-review-panel="">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="shrink-0 text-muted"><BranchIcon /></span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" title={status?.branch ?? ''}>
          {status?.branch ?? (statusSnapshot.loading ? t('Loading…') : '—')}
        </span>
        {onReviewAll !== undefined ? (
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-panel-raised hover:text-ink"
            onClick={() => onReviewAll(identity)}
          >
            {t('Review all changes')}
          </button>
        ) : null}
      </div>

      <div className="shrink-0 border-b border-line px-3 py-2.5">
        {loading ? (
          <div className="space-y-1.5" aria-busy="true" aria-label={t('Loading review notes')}>
            <div className="h-3 w-32 animate-pulse rounded bg-panel-raised/70 motion-reduce:animate-none" />
            <div className="h-3 w-48 animate-pulse rounded bg-panel-raised/50 motion-reduce:animate-none" />
          </div>
        ) : snapshot.error !== null ? (
          <div className="space-y-2">
            <Alert type="error" showIcon message={snapshot.error} />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void refreshReviewNotes(identity).catch(() => undefined)
              }}
            >
              {t('Retry')}
            </Button>
          </div>
        ) : counts.pendingComments > 0 ? (
          <>
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              {t('Pending review')}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              {counts.pendingComments === 1
                ? t('1 comment in 1 file. Nothing has been sent yet.')
                : counts.filesWithPending === 1
                  ? t('{count} comments in 1 file. Nothing has been sent yet.', {
                      count: counts.pendingComments,
                    })
                  : t('{count} comments in {files} files. Nothing has been sent yet.', {
                      count: counts.pendingComments,
                      files: counts.filesWithPending,
                    })}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-muted">
              <span className="rounded-full border border-line px-1.5 py-0.5">
                <span className="font-mono text-ink">{counts.pendingComments}</span> {t('pending')}
              </span>
              <span className="rounded-full border border-line px-1.5 py-0.5">
                <span className="font-mono text-ink">{fileRows.length}</span> {t('files')}
              </span>
            </div>
          </>
        ) : counts.openThreads > 0 ? (
          <>
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <span className="h-1.5 w-1.5 rounded-full bg-blue" aria-hidden="true" />
              {t('Changes requested')}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              {counts.openThreads === 1
                ? t('1 open thread. Resolve it after the agent updates, or reply with a follow-up.')
                : t('{count} open threads. Resolve them after the agent updates, or reply with a follow-up.', {
                    count: counts.openThreads,
                  })}
            </p>
          </>
        ) : counts.resolvedThreads > 0 ? (
          <>
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              {t('All comments resolved')}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              {t('The revision is clean. You can commit from Changes.')}
            </p>
          </>
        ) : (
          <>
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              {t('No review notes yet')}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              {t('Hover a changed line in a diff and click + to add a note.')}
            </p>
          </>
        )}
      </div>

      {notice !== null ? (
        <div className="shrink-0 border-b border-line bg-canvas px-3 py-1.5 text-[11px] text-muted">
          {notice}
        </div>
      ) : null}
      {actionError !== null ? (
        <div className="shrink-0 border-b border-danger/30 bg-danger/5 px-3 py-1.5 text-[11px] text-danger">
          {actionError}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {fileRows.length === 0 && !loading && snapshot.error === null ? (
          <div className="flex h-full flex-col items-center justify-center px-2 py-6 text-center">
            <p className="text-[11.5px] text-muted">
              {status !== null && status.clean
                ? t('Working tree is clean.')
                : t('Open a diff or review all changes to add notes.')}
            </p>
            {onReviewAll !== undefined ? (
              <Button className="mt-2" size="sm" variant="secondary" onClick={() => onReviewAll(identity)}>
                {t('Review all changes')}
              </Button>
            ) : null}
          </div>
        ) : (
          fileRows.map((row) => {
            const openThreads = row.threads.filter((thread) => thread.resolvedAt === undefined)
            const pendingCount = openThreads.filter((thread) => threadState(thread) === 'pending').length
            return (
              <section key={row.path} className="border-b border-line/70 py-2 last:border-b-0">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left font-mono text-[10.5px] text-muted hover:text-ink"
                    title={row.path}
                    onClick={() => openFile(row)}
                    disabled={onOpenDiff === undefined}
                  >
                    {row.path}
                  </button>
                  {openThreads.length > 0 ? (
                    <span className={`shrink-0 font-mono text-[10px] ${
                      pendingCount > 0 ? 'text-warning' : 'text-blue'
                    }`}>
                      {openThreads.length}
                    </span>
                  ) : null}
                </div>
                {openThreads.length > 0 ? (
                  <div className="mt-1.5 space-y-1.5 pl-2">
                    {openThreads.map((thread) => {
                      const state = threadState(thread)
                      return (
                        <div
                          key={thread.id}
                          className={`rounded-md border border-line bg-canvas px-2 py-1.5 ${
                            state === 'pending' ? 'border-l-2 border-l-warning' : 'border-l-2 border-l-blue'
                          }`}
                        >
                          <button
                            type="button"
                            className="block w-full text-left"
                            onClick={() => openFile(row)}
                            disabled={onOpenDiff === undefined}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[9.5px] text-muted">
                                {threadLineLabel(thread, t)}
                              </span>
                              <span className="min-w-0 flex-1" />
                              <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${stateClass(state)}`}>
                                {stateLabel(thread, t)}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink">
                              {thread.comments[thread.comments.length - 1]?.body ?? ''}
                            </p>
                          </button>
                          {state === 'sent' ? (
                            <div className="mt-1.5 flex items-center gap-3 text-[10.5px]">
                              <button
                                type="button"
                                className="text-success hover:underline disabled:opacity-40"
                                disabled={busyId !== null}
                                onClick={() => void resolve(thread, true)}
                              >
                                {busyId === thread.id ? t('Resolving…') : t('Resolve')}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </section>
            )
          })
        )}

        {resolvedThreads.length > 0 ? (
          <section className="mt-2 border-t border-line pt-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
              {t('Resolved')}
              <span className="font-mono text-[10px] font-normal text-faint">{resolvedThreads.length}</span>
            </div>
            <div className="mt-1.5 space-y-1">
              {resolvedThreads.map((thread) => (
                <div key={thread.id} className="flex items-start gap-2 py-1 text-[11px]">
                  <span className="shrink-0 rounded-full bg-success/10 px-1.5 py-0.5 text-[9.5px] font-medium text-success">
                    {t('Resolved')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[10px] text-muted">
                      {thread.filePath} · {threadLineLabel(thread, t)}
                    </div>
                    <div className="line-clamp-2 text-[10.5px] leading-relaxed text-muted">
                      {thread.comments[thread.comments.length - 1]?.body ?? ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 text-[10.5px] text-muted hover:text-ink disabled:opacity-40"
                    disabled={busyId !== null}
                    onClick={() => void resolve(thread, false)}
                  >
                    {busyId === thread.id ? t('Reopening…') : t('Reopen')}
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-line px-3 py-2.5">
        {counts.pendingComments > 0 ? (
          <>
            <Button block variant="primary" size="sm" onClick={() => setFinishOpen(true)}>
              {t('Finish review')}
            </Button>
            <p className="mt-1.5 text-center text-[10.5px] leading-relaxed text-faint">
              {t('Nothing is sent until you confirm. Comments stay editable while pending.')}
            </p>
          </>
        ) : counts.openThreads > 0 ? (
          <p className="text-center text-[10.5px] leading-relaxed text-faint">
            {t('Resolve fixed threads, or reply in a diff to send a follow-up.')}
          </p>
        ) : (
          <p className="text-center text-[10.5px] leading-relaxed text-faint">
            {t('Review notes are grouped here by file.')}
          </p>
        )}
      </div>

      <FinishReviewDialog
        open={finishOpen}
        identity={identity}
        threads={snapshot.threads}
        preferredSessionId={activeSessionId}
        totalFiles={fileRows.length}
        onClose={() => setFinishOpen(false)}
        onSent={({ target, queued }) => {
          setNotice(
            queued
              ? t('{count} comments queued for {target}.', {
                  count: counts.pendingComments,
                  target: target.harnessLabel,
                })
              : t('{count} comments sent to {target}.', {
                  count: counts.pendingComments,
                  target: target.harnessLabel,
                }),
          )
        }}
      />
    </div>
  )
}
