import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { gitApplyPatch, gitDiff } from '@shared/client/api/git'
import type { GitApplyPatchMode, GitDiff } from '@shared/client/types/git'
import type { ReviewFileView, ReviewThread } from '@shared/client/types/review'
import { Alert, Button, Checkbox } from '@shared/ui'
import { CloseIcon, FileIcon, ReviewIcon } from '@shared/workbench/icons'
import { DiffRow, WORKING_SCOPE_LABEL } from '@shared/workbench/files/DiffLineRow'
import { hunkPatch } from '@shared/workbench/files/hunk-patch'
import {
  collapseContext,
  countUnifiedDiffChanges,
  parseUnifiedDiff,
  type DiffLine,
  type DiffRow as ParsedDiffRow,
} from '@shared/workbench/files/parse-unified-diff'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { getWorktreeStatusStore, useWorktreeStatus } from '@shared/workbench/worktree-status-store'
import { useT } from '@shared/i18n'
import { FinishReviewDialog } from './FinishReviewDialog'
import { ReviewBar } from './ReviewBar'
import { ReviewNoteComposer } from './ReviewNoteComposer'
import { ReviewNotesIndexButton } from './ReviewNotesIndexButton'
import { ReviewOutdatedThreads } from './ReviewOutdatedThreads'
import { ReviewResolvedThreads } from './ReviewResolvedThreads'
import { revealReviewThread } from './review-reveal'
import { ReviewThreadCard } from './ReviewThreadCard'
import { reviewFileSections, scopeForThread, threadsForFileSections, type ReviewFileSection } from './review-files'
import { reviewCounts, threadState } from './review-state'
import { setReviewFileViewed, useReviewSnapshot, type ReviewIdentity } from './review-store'
import {
  anchorForDiffLine,
  diffContentHash,
  matchReviewThreadToLines,
  parsedDiffLines,
  type ReviewLineAnchor,
} from './review-anchors'

export interface AllChangesPaneProps {
  identity: WorktreeTabIdentity
  refreshKey?: number
  activeSessionId?: string | null
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  onChanged?: () => void
  onClose?: () => void
}

interface AllChangesFileSectionProps {
  identity: WorktreeTabIdentity
  section: ReviewFileSection
  threads: readonly ReviewThread[]
  views: readonly ReviewFileView[]
  refreshKey: number
  onChanged: () => void
  onRefresh: () => void
  onHash: (sectionKey: string, hash: string) => void
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function AllChangesFileSection({
  identity,
  section,
  threads,
  views,
  refreshKey,
  onChanged,
  onRefresh,
  onHash,
  onOpenDiff,
}: AllChangesFileSectionProps) {
  const t = useT()
  const reviewIdentity = useMemo<ReviewIdentity>(
    () => ({ hostId: identity.hostId, worktreeId: identity.worktreeId }),
    [identity.hostId, identity.worktreeId],
  )
  const sectionRef = useRef<HTMLElement | null>(null)
  const [shouldLoad, setShouldLoad] = useState(() => typeof IntersectionObserver === 'undefined')
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [busyHunk, setBusyHunk] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<number | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNote, setActionNote] = useState<string | null>(null)
  const [composer, setComposer] = useState<ReviewLineAnchor | null>(null)
  const [viewBusy, setViewBusy] = useState(false)
  const [viewError, setViewError] = useState<string | null>(null)

  useEffect(() => {
    setComposer(null)
    setConfirmDiscard(null)
    setActionError(null)
    setActionNote(null)
    setViewError(null)
  }, [section.path, section.scope])

  // Fetch offscreen file diffs only as they approach the viewport so a large
  // "All changes" review does not spawn one git diff per changed file at once.
  useEffect(() => {
    if (shouldLoad) return
    const element = sectionRef.current
    if (element === null) return
    if (typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShouldLoad(true)
        observer.disconnect()
      }
    }, { rootMargin: '600px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [shouldLoad])

  useEffect(() => {
    if (!shouldLoad) return
    const controller = new AbortController()
    setLoading(true)
    setDiff(null)
    setError(null)
    setExpanded(new Set())
    void gitDiff(identity.hostId, identity.worktreeId, section.path, section.scope, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setDiff(result)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(errorText(cause, t('Unable to read this diff.')))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [identity.hostId, identity.worktreeId, refreshKey, retryTick, section.path, section.scope, shouldLoad, t])

  const parsed = useMemo(() => (diff === null ? null : parseUnifiedDiff(diff.patch)), [diff])
  const resolvedThreads = useMemo(
    () => threads.filter((thread) => thread.resolvedAt !== undefined),
    [threads],
  )
  const counts = useMemo(() => {
    if (diff === null) return { additions: 0, deletions: 0 }
    return {
      additions: diff.additions ?? countUnifiedDiffChanges(diff.patch).additions,
      deletions: diff.deletions ?? countUnifiedDiffChanges(diff.patch).deletions,
    }
  }, [diff])
  const diffHash = useMemo(() => (diff === null ? '' : diffContentHash(diff.patch)), [diff])

  useEffect(() => {
    if (diffHash !== '') onHash(section.key, diffHash)
  }, [diffHash, onHash, section.key])

  const storedView = views.find((view) => view.filePath === section.path)
  const viewed = diff !== null && storedView !== undefined && storedView.diffHash === diffHash

  const allDiffLines = useMemo(() => (parsed === null ? [] : parsedDiffLines(parsed)), [parsed])
  const anchoredThreads = useMemo(() => {
    const byLine = new Map<DiffLine, ReviewThread[]>()
    const outdated: ReviewThread[] = []
    for (const thread of threads) {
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
  }, [allDiffLines, threads])
  const openThreads = threads.filter((thread) => thread.resolvedAt === undefined)
  const pendingThreads = openThreads.filter((thread) => threadState(thread) === 'pending')

  function renderDiffLine(line: DiffLine, key: string) {
    const anchor = anchorForDiffLine(line)
    const lineThreads = anchoredThreads.byLine.get(line) ?? []
    const composerOpen = composer !== null && anchor !== null
      && composer.side === anchor.side && composer.line === anchor.line
    return (
      <Fragment key={key}>
        <DiffRow
          line={line}
          onAddNote={anchor !== null ? () => setComposer(anchor) : undefined}
        />
        {lineThreads.map((thread) => (
          <ReviewThreadCard
            key={thread.id}
            identity={reviewIdentity}
            thread={thread}
            className="my-1.5 ml-[86px] mr-3"
          />
        ))}
        {composerOpen && composer !== null ? (
          <ReviewNoteComposer
            identity={reviewIdentity}
            filePath={section.path}
            oldPath={section.oldPath}
            scope={section.scope}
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
      await gitApplyPatch(identity.hostId, identity.worktreeId, section.path, patch, mode)
      setConfirmDiscard(null)
      setActionNote(
        mode === 'stage' ? t('Hunk staged.') : mode === 'unstage' ? t('Hunk unstaged.') : t('Hunk discarded.'),
      )
      void getWorktreeStatusStore()
        .refresh({ hostId: identity.hostId, worktreeId: identity.worktreeId }, { includeStats: true })
        .catch(() => undefined)
      onRefresh()
      onChanged()
    } catch (cause) {
      setActionError(errorText(cause, t('The hunk could not be applied.')))
    } finally {
      setBusyHunk(null)
    }
  }

  async function toggleViewed(next: boolean): Promise<void> {
    if (diff === null || diffHash === '' || viewBusy) return
    setViewBusy(true)
    setViewError(null)
    try {
      await setReviewFileViewed(reviewIdentity, section.path, diffHash, next)
    } catch (cause) {
      setViewError(errorText(cause, t('Unable to update the viewed state.')))
    } finally {
      setViewBusy(false)
    }
  }

  const hasText = parsed !== null && parsed.hunks.length > 0
  const displayPath = section.oldPath !== undefined && section.oldPath !== section.path
    ? `${section.oldPath} → ${section.path}`
    : section.path

  return (
    <section
      ref={sectionRef}
      className="border-b border-line last:border-b-0"
      data-review-file-section={section.path}
      data-review-scope={section.scope}
    >
      <div className="sticky top-0 z-10 flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <button
          type="button"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('Expand {path}', { path: section.path }) : t('Collapse {path}', { path: section.path })}
          onClick={() => setCollapsed((current) => !current)}
        >
          <span aria-hidden="true" className={`text-[10px] transition-transform ${collapsed ? '-rotate-90' : ''}`}>
            ▾
          </span>
        </button>
        <FileIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left font-mono text-[11px] text-ink hover:underline disabled:no-underline"
          title={displayPath}
          disabled={onOpenDiff === undefined}
          onClick={() => onOpenDiff?.(identity, {
            from: '',
            to: '',
            scope: section.scope,
            path: section.path,
            ...(section.oldPath !== undefined ? { oldPath: section.oldPath } : {}),
          })}
        >
          {displayPath}
        </button>
        <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
          {t(WORKING_SCOPE_LABEL[section.scope])}
        </span>
        {openThreads.length > 0 ? (
          <span className={`shrink-0 font-mono text-[9.5px] ${
            pendingThreads.length > 0 ? 'text-warning' : 'text-blue'
          }`}>
            {openThreads.length === 1
              ? t('1 thread')
              : t('{count} threads', { count: openThreads.length })}
          </span>
        ) : null}
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
          <span className="text-success">+{counts.additions}</span>
          <span className="text-danger">−{counts.deletions}</span>
        </span>
        <Checkbox
          checked={viewed}
          disabled={diff === null || viewBusy || diffHash === ''}
          onChange={(event) => void toggleViewed(event.target.checked)}
          className="shrink-0 items-center gap-1 text-[10.5px] text-muted"
          title={t('Mark this file as viewed')}
        >
          {t('Viewed')}
        </Checkbox>
      </div>

      {actionError !== null ? (
        <div className="border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-[10px] text-danger">
          {actionError}
        </div>
      ) : null}
      {actionNote !== null ? (
        <div className="border-b border-success/30 bg-success/5 px-3 py-1.5 text-[10px] text-success">
          {actionNote}
        </div>
      ) : null}
      {viewError !== null ? (
        <div className="border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-[10px] text-danger">
          {viewError}
        </div>
      ) : null}
      {diff?.truncated === true ? (
        <div className="border-b border-warning/40 bg-warning/10 px-3 py-1 text-[10px] text-warning">
          {t('This diff was truncated. Open the commit in a terminal for the full patch.')}
        </div>
      ) : null}

      {collapsed ? null : (
        <div className="overflow-x-auto bg-canvas py-2 font-mono text-[11.5px]">
          {loading ? (
            <div className="space-y-2 px-3 py-2" aria-label={t('Loading diff')} aria-busy="true">
              {[0, 1, 2, 3].map((row) => (
                <div
                  key={row}
                  className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                  style={{ width: `${40 + (row % 4) * 12}%` }}
                />
              ))}
            </div>
          ) : error !== null ? (
            <div className="space-y-2 px-3 py-2">
              <Alert type="error" showIcon message={error} />
              <Button size="sm" variant="ghost" onClick={() => setRetryTick((current) => current + 1)}>
                {t('Retry')}
              </Button>
            </div>
          ) : parsed?.binary === true || diff?.binary === true ? (
            <p className="px-4 py-6 text-center font-sans text-[11.5px] text-muted">
              {t('Binary file changed.')}
            </p>
          ) : !hasText ? (
            <p className="px-4 py-6 text-center font-sans text-[11.5px] text-muted">
              {t('No textual changes for this file.')}
            </p>
          ) : (
            <>
              {parsed.hunks.map((hunk, hunkIndex) => {
                const hasAnchoredThread = hunk.lines.some((line) => anchoredThreads.byLine.has(line))
                const rows: ParsedDiffRow[] = hasAnchoredThread
                  ? hunk.lines.map((line) => ({ kind: 'line', line }))
                  : collapseContext(hunk, 2, hunkIndex)
                return (
                  <section key={`${String(hunkIndex)}:${hunk.header}`} className="mb-2 last:mb-0">
                    <div className="flex min-w-max items-center gap-2 bg-panel/60 px-3 py-0.5 text-[10.5px] text-accent">
                      <span className="whitespace-pre">{hunk.header}</span>
                      {section.scope === 'unstaged' || section.scope === 'staged' ? (
                        <span className="ml-6 flex shrink-0 items-center gap-1 font-sans">
                          {section.scope === 'unstaged' ? (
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
            <ReviewResolvedThreads identity={reviewIdentity} threads={resolvedThreads} />
          ) : null}
          {!loading && error === null && parsed !== null && anchoredThreads.outdated.length > 0 ? (
            <ReviewOutdatedThreads identity={reviewIdentity} threads={anchoredThreads.outdated} />
          ) : null}
        </div>
      )}
    </section>
  )
}

export function AllChangesPane({
  identity,
  refreshKey = 0,
  activeSessionId = null,
  onOpenDiff,
  onChanged,
  onClose,
}: AllChangesPaneProps) {
  const t = useT()
  const reviewIdentity = useMemo<ReviewIdentity>(
    () => ({ hostId: identity.hostId, worktreeId: identity.worktreeId }),
    [identity.hostId, identity.worktreeId],
  )
  const snapshot = useReviewSnapshot(reviewIdentity)
  const statusSnapshot = useWorktreeStatus(identity, { includeStats: true, refreshOnMount: true })
  const status = statusSnapshot.status
  const [finishOpen, setFinishOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [hashes, setHashes] = useState<Record<string, string>>({})
  const [statusRetry, setStatusRetry] = useState(0)

  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (statusRetry === 0) return
    void getWorktreeStatusStore()
      .refresh({ hostId: identity.hostId, worktreeId: identity.worktreeId }, { includeStats: true })
      .catch(() => undefined)
  }, [identity.hostId, identity.worktreeId, statusRetry])

  const sections = useMemo(
    () => reviewFileSections(status, snapshot.threads),
    [snapshot.threads, status],
  )
  const threadsBySection = useMemo(
    () => threadsForFileSections(sections, snapshot.threads),
    [sections, snapshot.threads],
  )
  const counts = useMemo(() => reviewCounts(snapshot.threads), [snapshot.threads])
  function openIndexedThread(thread: ReviewThread): void {
    const rendered = [...document.querySelectorAll<HTMLElement>('[data-review-thread]')]
      .some((card) => card.getAttribute('data-review-thread') === thread.id)
    if (!rendered && onOpenDiff !== undefined) {
      onOpenDiff(identity, {
        from: '',
        to: '',
        scope: scopeForThread(status, thread),
        path: thread.filePath,
        ...(thread.oldPath !== undefined ? { oldPath: thread.oldPath } : {}),
      })
    }
    revealReviewThread(thread.id, { expandResolved: thread.resolvedAt !== undefined })
  }
  const uniquePaths = useMemo(() => new Set(sections.map((section) => section.path)), [sections])
  const viewedPaths = useMemo(() => {
    const viewed = new Set<string>()
    for (const section of sections) {
      const hash = hashes[section.key]
      if (hash === undefined) continue
      const view = snapshot.views.find((entry) => entry.filePath === section.path)
      if (view !== undefined && view.diffHash === hash) viewed.add(section.path)
    }
    return viewed
  }, [hashes, sections, snapshot.views])

  const handleHash = useCallback((sectionKey: string, hash: string): void => {
    setHashes((current) => (current[sectionKey] === hash ? current : { ...current, [sectionKey]: hash }))
  }, [])
  const handleRefresh = useCallback((): void => {
    setRefreshTick((current) => current + 1)
  }, [])
  const handleChanged = useCallback((): void => {
    onChanged?.()
  }, [onChanged])

  const loadingList = statusSnapshot.loading && status === null && sections.length === 0
  const listError = statusSnapshot.error

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas" data-all-changes="">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <span className="shrink-0 text-muted"><ReviewIcon className="h-3.5 w-3.5" /></span>
        <span className="shrink-0 text-[12.5px] font-medium text-ink">{t('All changes')}</span>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted">
          {uniquePaths.size === 1
            ? t('1 file')
            : t('{count} files', { count: uniquePaths.size })}
        </span>
        <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
          {t('Read-only')}
        </span>
        {onClose !== undefined ? (
          <button
            type="button"
            aria-label={t('Close All changes')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink"
            onClick={onClose}
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      <ReviewBar
        counts={counts}
        totalFiles={uniquePaths.size}
        viewedFiles={viewedPaths.size}
        notice={notice}
        onFinishReview={() => setFinishOpen(true)}
        notesIndex={(
          <ReviewNotesIndexButton
            threads={snapshot.threads}
            onOpenThread={openIndexedThread}
          />
        )}
      />
      {snapshot.loaded && counts.openThreads === 0 && counts.resolvedThreads === 0 ? (
        <div
          className="flex shrink-0 items-center gap-2 border-b border-line bg-canvas px-3 py-1.5 text-[10.5px] text-muted"
          data-review-empty-hint=""
        >
          <ReviewIcon className="h-3.5 w-3.5 shrink-0" />
          <span>{t('No review notes yet — hover a changed line in the diff and click + to add a note.')}</span>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {loadingList ? (
          <div className="space-y-3 p-4" aria-label={t('Loading changes')} aria-busy="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" style={{ width: `${55 + (row % 3) * 10}%` }} />
            ))}
          </div>
        ) : listError !== null && status === null && sections.length === 0 ? (
          <div className="space-y-2 p-4">
            <Alert type="error" showIcon message={listError} />
            <Button size="sm" variant="ghost" onClick={() => setStatusRetry((current) => current + 1)}>
              {t('Retry')}
            </Button>
          </div>
        ) : sections.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-5 py-10 text-center">
            <p className="text-[11.5px] font-medium text-ink">
              {status?.clean === true ? t('Working tree is clean') : t('No changes to review')}
            </p>
            <p className="mt-1 max-w-[22rem] text-[10.5px] leading-relaxed text-muted">
              {t('There are no changed files in this worktree.')}
            </p>
          </div>
        ) : (
          sections.map((section) => (
            <AllChangesFileSection
              key={section.key}
              identity={identity}
              section={section}
              threads={threadsBySection.get(section.key) ?? []}
              views={snapshot.views}
              refreshKey={refreshKey + refreshTick}
              onChanged={handleChanged}
              onRefresh={handleRefresh}
              onHash={handleHash}
              onOpenDiff={onOpenDiff}
            />
          ))
        )}
      </div>

      <FinishReviewDialog
        open={finishOpen}
        identity={reviewIdentity}
        threads={snapshot.threads}
        preferredSessionId={activeSessionId}
        totalFiles={uniquePaths.size}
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
