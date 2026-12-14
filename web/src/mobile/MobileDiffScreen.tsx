import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { gitApplyPatch, gitDiff } from '@shared/client/api/git'
import {
  discardPaths,
  resolveConflict,
  stagePaths,
  unstagePaths,
} from '@shared/client/api/scm'
import { Alert, Button, Dialog } from '../components/ui'
import { ChevronLeftIcon } from '@shared/workbench/icons'
import {
  collapseContext,
  countUnifiedDiffChanges,
  parseUnifiedDiff,
  type DiffLine,
} from '@shared/workbench/files/parse-unified-diff'
import { hunkPatch } from '@shared/workbench/files/hunk-patch'
import { useT } from '../i18n'
import type {
  GitApplyPatchMode,
  GitDiff,
  GitStatusArea,
  GitStatusKind,
} from '@shared/client/types/git'
import type { GitPathTarget } from '@shared/client/types/scm'
import { pathParts, scopeForArea, scopeLabel } from './review-model'

interface MobileDiffScreenProps {
  hostId: string
  worktreeId: string
  path: string
  oldPath?: string
  scope: GitStatusArea
  status: GitStatusKind
  conflicted?: boolean
  revision?: string
  /** False for the diff pushed from the read-only file preview. */
  actionable: boolean
  onBack: () => void
}

const LINE_CLASS: Record<DiffLine['kind'], string> = {
  context: 'text-muted',
  add: 'bg-success/10 text-success',
  remove: 'bg-danger/10 text-danger',
  meta: 'text-muted italic',
}

function DiffLineRow({ line }: { line: DiffLine }) {
  const marker = line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '
  return (
    <div className={`flex min-w-max leading-5 ${LINE_CLASS[line.kind]}`}>
      <span className="w-7 shrink-0 select-none border-r border-line/60 pr-1 text-right font-mono text-[9.5px] tabular-nums text-muted/60">
        {line.oldLine ?? ''}
      </span>
      <span className="w-7 shrink-0 select-none border-r border-line/60 pr-1 text-right font-mono text-[9.5px] tabular-nums text-muted/60">
        {line.newLine ?? ''}
      </span>
      <span className="w-4 shrink-0 select-none text-center font-mono">{line.kind === 'meta' ? '' : marker}</span>
      <span className="whitespace-pre pr-4 font-mono">{line.text.length > 0 ? line.text : ' '}</span>
    </div>
  )
}

export function MobileDiffScreen({
  hostId,
  worktreeId,
  path,
  oldPath,
  scope,
  status,
  conflicted = false,
  revision,
  actionable,
  onBack,
}: MobileDiffScreenProps) {
  const t = useT()
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [actionBusy, setActionBusy] = useState<null | 'stage' | 'unstage' | 'resolve' | 'discard'>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [hunkBusy, setHunkBusy] = useState<string | null>(null)
  const [hunkNote, setHunkNote] = useState<string | null>(null)
  const [confirmHunk, setConfirmHunk] = useState<number | null>(null)
  const [nonce, setNonce] = useState(0)
  const parts = pathParts(path)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setDiff(null)
    setExpanded(new Set())
    void gitDiff(hostId, worktreeId, path, scopeForArea(scope), controller.signal)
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
  }, [hostId, nonce, path, scope, t, worktreeId])

  const parsed = useMemo(() => (diff === null ? null : parseUnifiedDiff(diff.patch)), [diff])
  const counts = useMemo(() => {
    if (diff === null) return { additions: 0, deletions: 0 }
    return {
      additions: diff.additions ?? countUnifiedDiffChanges(diff.patch).additions,
      deletions: diff.deletions ?? countUnifiedDiffChanges(diff.patch).deletions,
    }
  }, [diff])
  const hasText = parsed !== null && parsed.hunks.length > 0

  function toggle(id: string): void {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const target: GitPathTarget = {
    path,
    ...(oldPath !== undefined ? { oldPath } : {}),
    area: scope,
    status,
    ...(conflicted ? { conflicted: true } : {}),
  }
  const canDiscard = scope === 'unstaged' || scope === 'untracked'

  async function runAction(kind: 'stage' | 'unstage' | 'resolve' | 'discard'): Promise<void> {
    if (actionBusy !== null) return
    setActionBusy(kind)
    setActionError(null)
    try {
      if (kind === 'stage') await stagePaths(hostId, worktreeId, [target])
      else if (kind === 'unstage') await unstagePaths(hostId, worktreeId, [target])
      else if (kind === 'resolve') await resolveConflict(hostId, worktreeId, path)
      else await discardPaths(hostId, worktreeId, [target], revision)
      setConfirmDiscard(false)
      onBack()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('The Git operation failed.'))
      setConfirmDiscard(false)
    } finally {
      setActionBusy(null)
    }
  }

  const primary: { kind: 'stage' | 'unstage' | 'resolve'; label: string } =
    scope === 'conflicted'
      ? { kind: 'resolve', label: t('Mark resolved') }
      : scope === 'staged'
        ? { kind: 'unstage', label: t('Unstage file') }
        : { kind: 'stage', label: t('Stage file') }

  async function applyHunk(index: number, mode: GitApplyPatchMode): Promise<void> {
    if (diff === null || hunkBusy !== null || actionBusy !== null) return
    const patch = hunkPatch(diff.patch, index)
    if (patch === null) {
      setActionError(t('That hunk is no longer in the diff.'))
      return
    }
    setHunkBusy(`${String(index)}:${mode}`)
    setActionError(null)
    setHunkNote(null)
    setConfirmHunk(null)
    try {
      await gitApplyPatch(hostId, worktreeId, path, patch, mode)
      setHunkNote(
        mode === 'stage'
          ? t('Hunk staged.')
          : mode === 'unstage'
            ? t('Hunk unstaged.')
            : t('Hunk discarded.'),
      )
      const next = await gitDiff(hostId, worktreeId, path, scopeForArea(scope))
      setDiff(next)
      setExpanded(new Set())
    } catch (cause) {
      setActionError(
        cause instanceof ApiError ? cause.message : t('The hunk could not be applied.'),
      )
    } finally {
      setHunkBusy(null)
    }
  }

  return (
    <div className="mobile-push-enter absolute inset-0 z-50 flex min-h-0 flex-col bg-canvas text-ink">
      <header className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          aria-label={t('Back')}
          onClick={onBack}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink active:bg-panel-raised"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em]">{parts.name}</span>
            <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
              <span className="text-success">+{counts.additions}</span>
              <span className="text-danger">−{counts.deletions}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 truncate font-mono text-[10px] text-muted">
              {oldPath !== undefined && oldPath !== path ? `${oldPath} → ${path}` : path}
            </span>
            <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
              {scopeLabel(scopeForArea(scope))}
            </span>
            {!actionable ? (
              <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
                {t('Read-only')}
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {error !== null ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <Alert type="error" showIcon message={error} />
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="mt-3 h-11 w-full rounded-xl border border-line bg-panel text-[13px] font-medium text-ink active:bg-panel-raised"
          >
            {t('Retry')}
          </button>
        </div>
      ) : loading ? (
        <div className="min-h-0 flex-1 space-y-2 p-4" aria-label={t('Loading diff')}>
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((row) => (
            <div key={row} className="h-4 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" style={{ width: `${40 + (row % 5) * 10}%` }} />
          ))}
        </div>
      ) : diff?.binary === true || parsed?.binary === true ? (
        <p className="px-6 py-10 text-center text-[12px] text-muted">{t('Binary file changed.')}</p>
      ) : !hasText ? (
        <p className="px-6 py-10 text-center text-[12px] text-muted">
          {t('No textual changes between these revisions.')}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto bg-canvas px-0 pb-[max(16px,env(safe-area-inset-bottom))] pt-2 font-mono text-[12px]">
          {parsed.hunks.map((hunk, hunkIndex) => {
            const rows = collapseContext(hunk, 3, hunkIndex)
            return (
              <section key={`${String(hunkIndex)}:${hunk.header}`} className="mb-2">
                <div className="flex min-w-max items-center gap-2 bg-panel/60 px-3 py-1 text-[10px] text-accent">
                  <span className="whitespace-pre">{hunk.header}</span>
                  {hunk.section.length > 0 ? <span className="text-muted">{hunk.section}</span> : null}
                </div>
                {actionable && (scope === 'unstaged' || scope === 'staged') ? (
                  <div className="sticky left-0 z-10 flex w-fit items-center gap-1 border-b border-line bg-panel/95 px-2 py-1">
                    {scope === 'unstaged' ? (
                      <>
                        <button
                          type="button"
                          disabled={hunkBusy !== null || actionBusy !== null}
                          onClick={() => void applyHunk(hunkIndex, 'stage')}
                          className="flex h-10 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[11px] font-medium text-ink active:bg-panel-raised disabled:opacity-40"
                        >
                          {hunkBusy === `${String(hunkIndex)}:stage` ? (
                            <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
                          ) : null}
                          {t('Stage hunk')}
                        </button>
                        <button
                          type="button"
                          disabled={hunkBusy !== null || actionBusy !== null}
                          onClick={() => setConfirmHunk(hunkIndex)}
                          className="flex h-10 items-center rounded-lg px-2.5 text-[11px] font-medium text-danger active:bg-danger/10 disabled:opacity-40"
                        >
                          {t('Discard hunk')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={hunkBusy !== null || actionBusy !== null}
                        onClick={() => void applyHunk(hunkIndex, 'unstage')}
                        className="flex h-10 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[11px] font-medium text-ink active:bg-panel-raised disabled:opacity-40"
                      >
                        {hunkBusy === `${String(hunkIndex)}:unstage` ? (
                          <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
                        ) : null}
                        {t('Unstage hunk')}
                      </button>
                    )}
                  </div>
                ) : null}
                {rows.map((row, rowIndex) => {
                  if (row.kind === 'line') {
                    return <DiffLineRow key={`${String(rowIndex)}:${row.line.oldLine ?? 'x'}:${row.line.newLine ?? 'y'}`} line={row.line} />
                  }
                  const open = expanded.has(row.id)
                  return (
                    <div key={row.id}>
                      <button
                        type="button"
                        onClick={() => toggle(row.id)}
                        className="flex min-w-max items-center gap-1.5 px-3 py-1 text-[10px] text-muted active:text-ink"
                      >
                        <span aria-hidden="true">{open ? '−' : '⋯'}</span>
                        {open
                          ? t('Collapse {count} lines', { count: row.count })
                          : t('{count} unchanged lines', { count: row.count })}
                      </button>
                      {open ? row.lines.map((line, index) => (
                        <DiffLineRow key={`${row.id}:${String(index)}`} line={line} />
                      )) : null}
                    </div>
                  )
                })}
              </section>
            )
          })}
        </div>
      )}

      {actionable ? (
        <div className="shrink-0 border-t border-line bg-panel px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {actionError !== null ? (
            <div className="mb-2">
              <Alert type="error" showIcon message={actionError} closable onClose={() => setActionError(null)} />
            </div>
          ) : hunkNote !== null ? (
            <p className="mb-2 text-[10.5px] text-success">{hunkNote}</p>
          ) : null}
          <div className="flex items-center gap-2">
            {canDiscard ? (
              <button
                type="button"
                disabled={actionBusy !== null || hunkBusy !== null}
                onClick={() => setConfirmDiscard(true)}
                className="h-11 rounded-xl px-3 text-[13px] font-medium text-danger active:bg-danger/10 disabled:opacity-40"
              >
                {t('Discard')}
              </button>
            ) : null}
            <span className="flex-1" />
            <button
              type="button"
              disabled={actionBusy !== null || hunkBusy !== null}
              onClick={() => void runAction(primary.kind)}
              className="flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-[13px] font-semibold text-accent-ink transition-transform active:scale-[0.98] disabled:opacity-50"
            >
              {actionBusy === primary.kind ? (
                <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
              ) : null}
              {primary.label}
            </button>
          </div>
        </div>
      ) : null}

      <Dialog
        open={confirmDiscard}
        title={t('Discard changes')}
        description={t('Discard changes to {path}?', { path })}
        onClose={() => {
          if (actionBusy === null) setConfirmDiscard(false)
        }}
        footer={(
          <>
            <Button variant="ghost" disabled={actionBusy !== null} onClick={() => setConfirmDiscard(false)}>
              {t('Cancel')}
            </Button>
            <Button tone="danger" loading={actionBusy === 'discard'} onClick={() => void runAction('discard')}>
              {t('Discard')}
            </Button>
          </>
        )}
      >
        <p className="text-[12px] leading-relaxed text-muted">
          {scope === 'untracked'
            ? t('The untracked file is deleted permanently.')
            : t('This cannot be undone.')}
        </p>
      </Dialog>

      <Dialog
        open={confirmHunk !== null}
        title={t('Discard hunk')}
        onClose={() => {
          if (hunkBusy === null) setConfirmHunk(null)
        }}
        footer={(
          <>
            <Button variant="ghost" disabled={hunkBusy !== null} onClick={() => setConfirmHunk(null)}>
              {t('Cancel')}
            </Button>
            <Button
              tone="danger"
              loading={confirmHunk !== null && hunkBusy === `${String(confirmHunk)}:discard`}
              onClick={() => {
                if (confirmHunk !== null) void applyHunk(confirmHunk, 'discard')
              }}
            >
              {t('Discard')}
            </Button>
          </>
        )}
      >
        <p className="text-[12px] leading-relaxed text-muted">{t('This cannot be undone.')}</p>
      </Dialog>
    </div>
  )
}
