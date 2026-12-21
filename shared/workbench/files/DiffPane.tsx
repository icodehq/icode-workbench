import { Fragment, useEffect, useMemo, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { gitApplyPatch, gitDiff, gitRevisionFileDiff } from '@shared/client/api/git'
import type { GitDiff } from '@shared/client/types/git'
import type { GitApplyPatchMode } from '@shared/client/types/git'
import { Alert, Button } from '@shared/ui'
import { CloseIcon, FileIcon } from '@shared/workbench/icons'
import { hunkPatch } from '@shared/workbench/files/hunk-patch'
import { DiffRow, WORKING_SCOPE_LABEL } from '@shared/workbench/files/DiffLineRow'
import {
  collapseContext,
  countUnifiedDiffChanges,
  parseUnifiedDiff,
  type DiffLine,
  type DiffRow as ParsedDiffRow,
} from '@shared/workbench/files/parse-unified-diff'
import { shortRevision, EMPTY_TREE_OID } from '@shared/workbench/files/git-revisions'
import type { ReviewThread } from '@shared/client/types/review'
import {
  anchorForDiffLine,
  matchReviewThreadToLines,
  parsedDiffLines,
  threadMatchesPath,
  type ReviewLineAnchor,
} from '@shared/workbench/review/review-anchors'
import { FinishReviewDialog } from '@shared/workbench/review/FinishReviewDialog'
import { ReviewBar } from '@shared/workbench/review/ReviewBar'
import { ReviewNoteComposer } from '@shared/workbench/review/ReviewNoteComposer'
import { ReviewNotesIndexButton } from '@shared/workbench/review/ReviewNotesIndexButton'
import { ReviewOutdatedThreads } from '@shared/workbench/review/ReviewOutdatedThreads'
import { ReviewResolvedThreads } from '@shared/workbench/review/ReviewResolvedThreads'
import { revealReviewThread } from '@shared/workbench/review/review-reveal'
import { ReviewThreadCard } from '@shared/workbench/review/ReviewThreadCard'
import { reviewCounts } from '@shared/workbench/review/review-state'
import { useReviewSnapshot } from '@shared/workbench/review/review-store'
import { useT } from '@shared/i18n'

type WorkingScope = 'staged' | 'unstaged' | 'untracked' | 'conflict'

interface DiffPaneProps {
  hostId: string
  worktreeId: string
  path: string
  oldPath?: string
  from: string
  to: string
  scope?: WorkingScope
  revisionLabel?: string
  refreshKey?: number
  /** Sidebar-selected session, used as the Finish review target hint. */
  preferredSessionId?: string | null
  onChanged?: () => void
  onClose?: () => void
  /** Open/focus another file's diff from the ReviewBar notes index. */
  onOpenThread?: (thread: ReviewThread) => void
}

/**
 * One read-only unified diff tab. It renders the exact patch Git produced for
 * a commit/parent comparison, with long unchanged runs collapsible.
 */
export function DiffPane({
  hostId,
  worktreeId,
  path,
  oldPath,
  from,
  to,
  scope,
  revisionLabel,
  refreshKey = 0,
  preferredSessionId = null,
  onChanged,
  onClose,
  onOpenThread,
}: DiffPaneProps) {
  const t = useT()
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [refreshTick, setRefreshTick] = useState(0)
  const [busyHunk, setBusyHunk] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<number | null>(null)
  const [actionNote, setActionNote] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [composer, setComposer] = useState<ReviewLineAnchor | null>(null)
  const [finishOpen, setFinishOpen] = useState(false)
  const [reviewNotice, setReviewNotice] = useState<string | null>(null)
  const reviewIdentity = useMemo(() => ({ hostId, worktreeId }), [hostId, worktreeId])
  const reviewSnapshot = useReviewSnapshot(scope !== undefined ? reviewIdentity : null)

  useEffect(() => {
    setComposer(null)
  }, [from, path, scope, to])

  useEffect(() => {
    if (reviewNotice === null) return
    const timer = window.setTimeout(() => setReviewNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [reviewNotice])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setDiff(null)
    setError(null)
    setExpanded(new Set())
    const request = scope !== undefined
      ? gitDiff(hostId, worktreeId, path, scope, controller.signal)
      : gitRevisionFileDiff(
          hostId,
          worktreeId,
          { from, to, path, ...(oldPath ? { oldPath } : {}) },
          controller.signal,
        )
    void request
      .then((result) => {
        if (!controller.signal.aborted) setDiff(result)
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(cause instanceof ApiError ? cause.message : t('Unable to read this diff.'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [from, hostId, oldPath, path, refreshKey, refreshTick, scope, to, worktreeId])

  const parsed = useMemo(() => (diff === null ? null : parseUnifiedDiff(diff.patch)), [diff])
  const counts = useMemo(() => {
    if (diff === null) return { additions: 0, deletions: 0 }
    return {
      additions: diff.additions ?? countUnifiedDiffChanges(diff.patch).additions,
      deletions: diff.deletions ?? countUnifiedDiffChanges(diff.patch).deletions,
    }
  }, [diff])
  const allDiffLines = useMemo(
    () => (parsed === null ? [] : parsedDiffLines(parsed)),
    [parsed],
  )
  const fileReviewThreads = useMemo(
    () => scope === undefined
      ? []
      : reviewSnapshot.threads.filter((thread) => threadMatchesPath(thread, path)),
    [path, reviewSnapshot.threads, scope],
  )
  const anchoredThreads = useMemo(() => {
    const byLine = new Map<DiffLine, ReviewThread[]>()
    const outdated: ReviewThread[] = []
    for (const thread of fileReviewThreads) {
      if (thread.resolvedAt !== undefined) continue
      const match = matchReviewThreadToLines(thread, allDiffLines)
      if (match.line === null) {
        outdated.push(thread)
        continue
      }
      const existing = byLine.get(match.line)
      if (existing === undefined) byLine.set(match.line, [thread])
      else existing.push(thread)
    }
    return { byLine, outdated }
  }, [allDiffLines, fileReviewThreads])
  const worktreeReviewCounts = useMemo(
    () => reviewCounts(reviewSnapshot.threads),
    [reviewSnapshot.threads],
  )
  const resolvedThreadsForFile = useMemo(
    () => fileReviewThreads.filter((thread) => thread.resolvedAt !== undefined),
    [fileReviewThreads],
  )

  function openIndexedThread(thread: ReviewThread): void {
    if (!threadMatchesPath(thread, path)) onOpenThread?.(thread)
    revealReviewThread(thread.id, { expandResolved: thread.resolvedAt !== undefined })
  }

  function renderDiffLine(line: DiffLine, key: string) {
    const anchor = scope !== undefined ? anchorForDiffLine(line) : null
    const threads = anchoredThreads.byLine.get(line) ?? []
    const composerOpen = composer !== null && anchor !== null
      && composer.side === anchor.side && composer.line === anchor.line
    return (
      <Fragment key={key}>
        <DiffRow
          line={line}
          onAddNote={anchor !== null ? () => setComposer(anchor) : undefined}
        />
        {threads.map((thread) => (
          <ReviewThreadCard
            key={thread.id}
            identity={reviewIdentity}
            thread={thread}
            className="my-1.5 ml-[86px] mr-3"
          />
        ))}
        {composerOpen && composer !== null && scope !== undefined ? (
          <ReviewNoteComposer
            identity={reviewIdentity}
            filePath={path}
            oldPath={oldPath}
            scope={scope}
            anchor={composer}
            onClose={() => setComposer(null)}
            className="my-1.5 ml-[86px] mr-3"
          />
        ) : null}
      </Fragment>
    )
  }

  function toggle(id: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function applyHunk(index: number, mode: GitApplyPatchMode): Promise<void> {
    if (diff === null) return
    if (mode === 'discard' && confirmDiscard !== index) {
      setConfirmDiscard(index)
      return
    }
    const patch = hunkPatch(diff.patch, index)
    if (patch === null) {
      setActionError(t('That hunk is no longer in the diff.'))
      return
    }
    setBusyHunk(`${String(index)}:${mode}`)
    setActionError(null)
    setActionNote(null)
    try {
      await gitApplyPatch(hostId, worktreeId, path, patch, mode)
      setConfirmDiscard(null)
      setActionNote(
        mode === 'stage' ? t('Hunk staged.') : mode === 'unstage' ? t('Hunk unstaged.') : t('Hunk discarded.'),
      )
      setRefreshTick((current) => current + 1)
      onChanged?.()
    } catch (cause) {
      setActionError(cause instanceof ApiError ? cause.message : t('The hunk could not be applied.'))
    } finally {
      setBusyHunk(null)
    }
  }

  const hasText = parsed !== null && parsed.hunks.length > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <FileIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={path}>
          {oldPath !== undefined && oldPath !== path ? `${oldPath} → ${path}` : path}
        </span>
        <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
          {t('Read-only')}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
          <span className="text-success">+{counts.additions}</span>
          <span className="text-danger">−{counts.deletions}</span>
        </span>
        {scope !== undefined ? (
          <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
            {t(WORKING_SCOPE_LABEL[scope])}
          </span>
        ) : (
          <span className="shrink-0 font-mono text-[9.5px] text-muted">
            {from === EMPTY_TREE_OID ? 'root' : shortRevision(from)}…{revisionLabel ?? shortRevision(to)}
          </span>
        )}
        {onClose !== undefined ? (
          <button
            type="button"
            aria-label={t('Close diff')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink"
            onClick={onClose}
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      {scope !== undefined ? (
        <ReviewBar
          counts={worktreeReviewCounts}
          notice={reviewNotice}
          onFinishReview={() => setFinishOpen(true)}
          notesIndex={(
            <ReviewNotesIndexButton
              threads={reviewSnapshot.threads}
              onOpenThread={openIndexedThread}
            />
          )}
        />
      ) : null}

      {actionError !== null ? (
        <div className="shrink-0 border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-[10px] text-danger">
          {actionError}
        </div>
      ) : null}
      {actionNote !== null ? (
        <div className="shrink-0 border-b border-success/30 bg-success/5 px-3 py-1.5 text-[10px] text-success">
          {actionNote}
        </div>
      ) : null}

      {diff?.truncated === true ? (
        <div className="shrink-0 border-b border-warning/40 bg-warning/10 px-3 py-1 text-[10px] text-warning">
          {t('This diff was truncated. Open the commit in a terminal for the full patch.')}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto bg-canvas py-2 font-mono text-[11.5px]">
        {loading ? (
          <div className="space-y-2 px-3 py-2" aria-label={t('Loading diff')} aria-busy="true">
            {[0, 1, 2, 3, 4, 5].map((row) => (
              <div
                key={row}
                className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                style={{ width: `${40 + (row % 4) * 12}%` }}
              />
            ))}
          </div>
        ) : error !== null ? (
          <div className="px-3 py-2">
            <Alert type="error" showIcon message={error} />
          </div>
        ) : parsed?.binary === true || diff?.binary === true ? (
          <p className="px-4 py-6 text-center font-sans text-[11.5px] text-muted">
            {t('Binary file changed.')}
          </p>
        ) : !hasText ? (
          <p className="px-4 py-6 text-center font-sans text-[11.5px] text-muted">
            {t('No textual changes between these revisions.')}
          </p>
        ) : (
          <>
          {parsed.hunks.map((hunk, hunkIndex) => {
            const hasAnchoredThread = hunk.lines.some((line) => anchoredThreads.byLine.has(line))
            const rows: ParsedDiffRow[] = hasAnchoredThread
              ? hunk.lines.map((line) => ({ kind: 'line', line }))
              : collapseContext(hunk, 2, hunkIndex)
            return (
              <section key={`${String(hunkIndex)}:${hunk.header}`} className="mb-2">
                <div className="flex min-w-max items-center gap-2 bg-panel/60 px-3 py-0.5 text-[10.5px] text-accent">
                  <span className="whitespace-pre">{hunk.header}</span>
                  {scope === 'unstaged' || scope === 'staged' ? (
                    <span className="ml-6 flex shrink-0 items-center gap-1 font-sans">
                      {scope === 'unstaged' ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busyHunk === `${String(hunkIndex)}:stage`}
                            disabled={busyHunk !== null}
                            onClick={() => void applyHunk(hunkIndex, 'stage')}
                          >
                            {t('Stage hunk')}
                          </Button>
                          <button
                            type="button"
                            disabled={busyHunk !== null}
                            className={`rounded px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-40 ${
                              confirmDiscard === hunkIndex
                                ? 'bg-danger/15 text-danger'
                                : 'text-muted hover:bg-panel-raised hover:text-ink'
                            }`}
                            onClick={() => void applyHunk(hunkIndex, 'discard')}
                          >
                            {confirmDiscard === hunkIndex ? t('Confirm') : t('Discard hunk')}
                          </button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busyHunk === `${String(hunkIndex)}:unstage`}
                          disabled={busyHunk !== null}
                          onClick={() => void applyHunk(hunkIndex, 'unstage')}
                        >
                          {t('Unstage hunk')}
                        </Button>
                      )}
                    </span>
                  ) : null}
                </div>
                {rows.map((row, rowIndex) => {
                  if (row.kind === 'line') {
                    return renderDiffLine(
                      row.line,
                      `${String(rowIndex)}:${row.line.oldLine ?? 'x'}:${row.line.newLine ?? 'y'}`,
                    )
                  }
                  const open = expanded.has(row.id)
                  if (open) {
                    return (
                      <div key={row.id}>
                        <button
                          type="button"
                          className="flex min-w-max items-center gap-2 px-3 py-0.5 text-[10px] text-muted hover:text-ink"
                          onClick={() => toggle(row.id)}
                        >
                          {t('Collapse {count} lines', { count: row.count })}
                        </button>
                        {row.lines.map((line, index) => renderDiffLine(line, `${row.id}:${String(index)}`))}
                      </div>
                    )
                  }
                  return (
                    <button
                      key={row.id}
                      type="button"
                      className="flex min-w-max items-center gap-2 px-3 py-0.5 text-left text-[10px] text-muted transition-colors hover:bg-panel-raised/50 hover:text-ink"
                      onClick={() => toggle(row.id)}
                    >
                      <span aria-hidden="true">⋯</span>
                      {t('{count} unchanged lines', { count: row.count })}
                    </button>
                  )
                })}
              </section>
            )
          })}
        </>
        )}
        {!loading && error === null ? (
          <ReviewResolvedThreads identity={reviewIdentity} threads={resolvedThreadsForFile} />
        ) : null}
        {!loading && error === null && parsed !== null && anchoredThreads.outdated.length > 0 ? (
          <ReviewOutdatedThreads identity={reviewIdentity} threads={anchoredThreads.outdated} />
        ) : null}
      </div>
      <FinishReviewDialog
        open={finishOpen}
        identity={reviewIdentity}
        threads={reviewSnapshot.threads}
        preferredSessionId={preferredSessionId}
        onClose={() => setFinishOpen(false)}
        onSent={({ target, queued }) => {
          setReviewNotice(
            queued
              ? t('{count} comments queued for {target}.', {
                  count: worktreeReviewCounts.pendingComments,
                  target: target.harnessLabel,
                })
              : t('{count} comments sent to {target}.', {
                  count: worktreeReviewCounts.pendingComments,
                  target: target.harnessLabel,
                }),
          )
        }}
      />
    </div>
  )
}
