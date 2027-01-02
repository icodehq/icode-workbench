import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { gitCommitDetail, gitLog } from '@shared/client/api/git'
import { cherryPickCommit, resetToCommit, revertCommit } from '@shared/client/api/scm'
import type { GitCommitDetail, GitLogEntry } from '@shared/client/types/git'
import type { GitResetMode } from '@shared/client/types/scm'
import { Alert, Button, Dialog, Input, Select } from '@shared/ui'
import { CloseIcon, SearchIcon } from '@shared/workbench/icons'
import { EMPTY_TREE_OID, shortRevision } from './git-revisions'
import { useVirtualWindow } from './use-virtual-window'
import { inspectorHistoryRowHeight } from './virtual-window'
import type { OpenDiffInput, WorktreeTabIdentity } from '../workspace-tabs'
import { useT } from '@shared/i18n'

export interface HistoryFocus {
  path: string
  /** Bumped for every explicit "show history" request. */
  nonce: number
}

interface HistoryPanelProps {
  identity: WorktreeTabIdentity
  baseOid?: string | null
  baseRef?: string | null
  focus?: HistoryFocus | null
  onOpenDiff: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  onGitChanged?: () => void
}

const PAGE_SIZE = 30

function formatAge(seconds: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds)
  if (elapsed < 60) return t('just now')
  if (elapsed < 3600) return t('{n}m ago', { n: Math.floor(elapsed / 60) })
  if (elapsed < 86400) return t('{n}h ago', { n: Math.floor(elapsed / 3600) })
  if (elapsed < 86400 * 30) return t('{n}d ago', { n: Math.floor(elapsed / 86400) })
  if (elapsed < 86400 * 365) return t('{n}mo ago', { n: Math.floor(elapsed / (86400 * 30)) })
  return t('{n}y ago', { n: Math.floor(elapsed / (86400 * 365)) })
}

function formatDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Commit bodies from `%B` repeat the subject; show only the extra text. */
function commitBody(body: string, subject: string): string {
  const trimmed = body.trim()
  if (trimmed === subject) return ''
  if (trimmed.startsWith(subject)) return trimmed.slice(subject.length).trim()
  return trimmed
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

const STATUS_TONE: Record<string, string> = {
  added: 'text-success',
  modified: 'text-warning',
  deleted: 'text-danger',
  renamed: 'text-accent',
  copied: 'text-accent',
}

function statusLetter(status: string): string {
  switch (status) {
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    default:
      return 'M'
  }
}

const HistoryCommitRow = memo(function HistoryCommitRow({
  commit,
  last,
  rowHeight,
  onSelect,
}: {
  commit: GitLogEntry
  last: boolean
  rowHeight: number
  onSelect: (commit: GitLogEntry) => void
}) {
  const t = useT()
  const merge = commit.parents !== undefined && commit.parents.length > 1
  return (
    <li className="relative" style={{ height: `${String(rowHeight)}px` }}>
      <button
        type="button"
        data-history-commit={commit.shortOid}
        className="ic-history-row flex h-full w-full gap-2 px-3 text-left transition-colors duration-100 ease-out hover:bg-panel-raised/60 active:bg-panel-raised/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
        onClick={() => onSelect(commit)}
      >
        <span aria-hidden="true" className="relative w-3 shrink-0">
          {!last ? (
            <span className="absolute left-[5px] top-[13px] bottom-0 w-px bg-line" />
          ) : null}
          <span className="absolute left-[2px] top-[5px] h-1.5 w-1.5 rounded-full border border-accent bg-panel" />
        </span>
        <span className="min-w-0 flex-1 py-1.5">
          <span className="flex items-center gap-1">
            <span className="ic-history-subject min-w-0 flex-1 truncate text-[11px] text-ink" dir="auto">
              {commit.subject}
            </span>
            {merge ? (
              <span className="ic-chip shrink-0 rounded border border-line px-1 text-[8.5px] uppercase text-muted">
                merge
              </span>
            ) : null}
          </span>
          <span className="ic-history-meta mt-0.5 flex min-w-0 items-center gap-1.5 text-[9.5px] text-muted">
            <span className="font-mono">{commit.shortOid}</span>
            <span className="min-w-0 truncate">{commit.author}</span>
            <span className="ml-auto shrink-0">{formatAge(commit.authoredAt, t)}</span>
          </span>
          {commit.refs !== undefined && commit.refs.length > 0 ? (
            <span className="ic-history-refs mt-1 flex min-w-0 items-center gap-1 overflow-hidden">
              {commit.refs.slice(0, 2).map((ref) => (
                <span
                  key={ref}
                  className="ic-chip min-w-0 max-w-[150px] shrink truncate rounded border border-accent/30 bg-accent/5 px-1 py-px font-mono text-[8.5px] text-accent"
                  title={ref}
                >
                  {ref}
                </span>
              ))}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  )
})

/**
 * Inspector history: paged commit log, commit detail, and read-only diff tabs.
 * It never mutates the repository; the path filter scopes `git log -- path`.
 */
export function HistoryPanel({
  identity,
  baseOid = null,
  baseRef = null,
  focus = null,
  onOpenDiff,
  onGitChanged,
}: HistoryPanelProps) {
  const t = useT()
  const [scope, setScope] = useState<'all' | 'base'>('all')
  const [pathInput, setPathInput] = useState(focus?.path ?? '')
  const [pathFilter, setPathFilter] = useState(focus?.path ?? '')
  const [commits, setCommits] = useState<GitLogEntry[]>([])
  const [branch, setBranch] = useState<string>('')
  const [headOid, setHeadOid] = useState<string>('')
  const [ahead, setAhead] = useState(0)
  const [behind, setBehind] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextSkip, setNextSkip] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<GitLogEntry | null>(null)
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [parentChoice, setParentChoice] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [action, setAction] = useState<'cherry-pick' | 'revert' | 'reset' | null>(null)
  const [resetMode, setResetMode] = useState<GitResetMode>('mixed')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const listSequence = useRef(0)
  const detailSequence = useRef(0)
  const appliedFocus = useRef(0)
  const rowHeight = inspectorHistoryRowHeight()
  const virtual = useVirtualWindow({ rowCount: commits.length, rowHeight })
  const visibleCommits = useMemo(
    () => commits.slice(virtual.start, virtual.end),
    [commits, virtual.end, virtual.start],
  )
  const selectCommitRef = useRef<(commit: GitLogEntry) => void>(() => undefined)
  selectCommitRef.current = selectCommit
  const onSelectCommit = useMemo(
    () => (commit: GitLogEntry) => selectCommitRef.current(commit),
    [],
  )

  useEffect(() => {
    if (focus === null || focus.nonce === appliedFocus.current) return
    appliedFocus.current = focus.nonce
    setPathInput(focus.path)
    setPathFilter(focus.path)
    setSelected(null)
  }, [focus])

  useEffect(() => {
    const controller = new AbortController()
    const request = ++listSequence.current
    const ref = scope === 'base' && baseOid !== null ? `${baseOid}..HEAD` : undefined
    setLoading(true)
    setError(null)
    setCommits([])
    setHasMore(false)
    setNextSkip(0)
    void gitLog(
      identity.hostId,
      identity.worktreeId,
      {
        limit: PAGE_SIZE,
        ...(ref === undefined ? {} : { ref }),
        ...(pathFilter.trim() === '' ? {} : { path: pathFilter.trim() }),
      },
      controller.signal,
    )
      .then((page) => {
        if (request !== listSequence.current) return
        setCommits(page.commits)
        setBranch(page.branch ?? '')
        setHeadOid(page.headOid ?? '')
        setAhead(page.ahead)
        setBehind(page.behind)
        setHasMore(page.hasMore)
        setNextSkip(page.nextSkip)
      })
      .catch((cause) => {
        if (controller.signal.aborted || request !== listSequence.current) return
        setError(errorText(cause, t('Unable to read history.')))
      })
      .finally(() => {
        if (request === listSequence.current) setLoading(false)
      })
    return () => controller.abort()
  }, [baseOid, identity.hostId, identity.worktreeId, pathFilter, refreshTick, scope])

  useEffect(() => {
    if (selected === null) {
      setDetail(null)
      setDetailError(null)
      return
    }
    const controller = new AbortController()
    const request = ++detailSequence.current
    setDetailLoading(true)
    setDetailError(null)
    setDetail(null)
    void gitCommitDetail(
      identity.hostId,
      identity.worktreeId,
      selected.oid,
      parentChoice === '' ? undefined : parentChoice,
      controller.signal,
    )
      .then((result) => {
        if (request !== detailSequence.current) return
        setDetail(result)
      })
      .catch((cause) => {
        if (controller.signal.aborted || request !== detailSequence.current) return
        setDetailError(errorText(cause, t('Unable to read this commit.')))
      })
      .finally(() => {
        if (request === detailSequence.current) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [identity.hostId, identity.worktreeId, parentChoice, selected])

  async function loadMore(): Promise<void> {
    if (loading || !hasMore) return
    const request = ++listSequence.current
    setLoading(true)
    setError(null)
    const ref = scope === 'base' && baseOid !== null ? `${baseOid}..HEAD` : undefined
    try {
      const page = await gitLog(identity.hostId, identity.worktreeId, {
        limit: PAGE_SIZE,
        skip: nextSkip,
        ...(ref === undefined ? {} : { ref }),
        ...(pathFilter.trim() === '' ? {} : { path: pathFilter.trim() }),
      })
      if (request !== listSequence.current) return
      setCommits((current) => [...current, ...page.commits])
      setHasMore(page.hasMore)
      setNextSkip(page.nextSkip)
    } catch (cause) {
      if (request === listSequence.current) {
        setError(errorText(cause, t('Unable to read more history.')))
      }
    } finally {
      if (request === listSequence.current) setLoading(false)
    }
  }

  function selectCommit(commit: GitLogEntry): void {
    setParentChoice(commit.parents?.[0] ?? '')
    setDetail(null)
    setSelected(commit)
  }

  function openFileDiff(file: GitCommitDetail['files'][number]): void {
    if (detail === null) return
    onOpenDiff(identity, {
      from: detail.parentOid !== undefined && detail.parentOid !== '' ? detail.parentOid : EMPTY_TREE_OID,
      to: detail.oid,
      path: file.path,
      ...(file.oldPath !== undefined ? { oldPath: file.oldPath } : {}),
      revisionLabel: detail.shortOid,
    })
  }

  async function runCommitAction(): Promise<void> {
    if (selected === null || action === null || actionBusy) return
    setActionBusy(true)
    setActionError(null)
    try {
      if (action === 'reset') {
        await resetToCommit(identity.hostId, identity.worktreeId, selected.oid, resetMode)
        setAction(null)
        setSelected(null)
      } else if (action === 'cherry-pick') {
        const result = await cherryPickCommit(identity.hostId, identity.worktreeId, selected.oid)
        if (result.conflict) {
          setActionError(t('Cherry-pick stopped with conflicts. Resolve them in Changes.'))
        } else {
          setAction(null)
          setSelected(null)
        }
      } else {
        const result = await revertCommit(identity.hostId, identity.worktreeId, selected.oid)
        if (result.conflict) {
          setActionError(t('Revert stopped with conflicts. Resolve them in Changes.'))
        } else {
          setAction(null)
          setSelected(null)
        }
      }
      setRefreshTick((current) => current + 1)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('The Git operation failed.')))
    } finally {
      setActionBusy(false)
    }
  }

  if (selected !== null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="rounded-md px-1.5 py-0.5 text-[10.5px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {t('← History')}
          </button>
          <span className="min-w-0 flex-1 truncate text-[10px] text-muted" title={selected.subject}>
            {selected.shortOid}
          </span>
          <button
            type="button"
            aria-label={t('Close commit detail')}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={() => setSelected(null)}
          >
            <CloseIcon className="h-2.5 w-2.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-[12.5px] font-medium leading-snug text-ink">{selected.subject}</h2>
            <p className="mt-1 text-[10px] text-muted">
              {selected.author} · {formatDate(selected.authoredAt)}
            </p>
            {detail !== null ? (
              <p className="mt-1 flex items-center gap-2 text-[10px] tabular-nums text-muted">
                <span className="text-success">+{detail.additions}</span>
                <span className="text-danger">−{detail.deletions}</span>
                <span>· {t('{count} files', { count: detail.files.length })}</span>
              </p>
            ) : null}
            {selected.parents !== undefined && selected.parents.length > 1 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <span className="text-[9.5px] uppercase tracking-wide text-muted">{t('Against')}</span>
                {selected.parents.map((parent, index) => (
                  <button
                    key={parent}
                    type="button"
                    aria-pressed={parentChoice === parent}
                    onClick={() => setParentChoice(parent)}
                    className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                      parentChoice === parent
                        ? 'border-accent/60 bg-accent/10 text-ink'
                        : 'border-line text-muted hover:text-ink'
                    }`}
                  >
                    {index === 0 ? '1st' : `${String(index + 1)}th`} {shortRevision(parent)}
                  </button>
                ))}
              </div>
            ) : null}
            {detail !== null ? (() => {
              const body = commitBody(detail.body ?? '', selected.subject)
              return body === '' ? null : (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-[10.5px] leading-relaxed text-muted">
                  {body}
                </pre>
              )
            })() : null}
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <button
                type="button"
                className="rounded-md border border-line px-1.5 py-0.5 text-[10px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={() => { setActionError(null); setAction('cherry-pick') }}
              >
                Cherry-pick
              </button>
              <button
                type="button"
                className="rounded-md border border-line px-1.5 py-0.5 text-[10px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={() => { setActionError(null); setAction('revert') }}
              >
                Revert
              </button>
              <button
                type="button"
                className="rounded-md border border-danger/40 px-1.5 py-0.5 text-[10px] text-danger transition-[color,background-color,transform] duration-150 ease-out hover:bg-danger/10 active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={() => { setActionError(null); setResetMode('mixed'); setAction('reset') }}
              >
                {t('Reset…')}
              </button>
            </div>
          </div>
          {detailLoading ? (
            <div className="space-y-2 p-4" aria-busy="true">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-3 animate-pulse rounded bg-panel-raised/60" />
              ))}
            </div>
          ) : detailError !== null ? (
            <div className="p-3">
              <Alert type="error" showIcon message={detailError} />
            </div>
          ) : detail === null ? null : detail.files.length === 0 ? (
            <p className="px-4 py-6 text-center text-[11px] text-muted">
              {t('No file changes in this commit.')}
            </p>
          ) : (
            <ul>
              {detail.files.map((file) => (
                <li key={`${file.status}:${file.oldPath ?? ''}:${file.path}`}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 border-b border-line/60 px-3 py-1.5 text-left transition-colors duration-100 ease-out hover:bg-panel-raised/50 active:bg-panel-raised/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                    onClick={() => openFileDiff(file)}
                    title={t('Open diff for {path}', { path: file.path })}
                  >
                    <span className={`w-3 shrink-0 text-center font-mono text-[10px] ${STATUS_TONE[file.status] ?? 'text-muted'}`}>
                      {statusLetter(file.status)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" dir="auto">
                      {file.oldPath !== undefined && file.oldPath !== file.path
                        ? `${file.oldPath} → ${file.path}`
                        : file.path}
                    </span>
                    {file.binary === true ? (
                      <span className="shrink-0 text-[9px] text-muted">bin</span>
                    ) : (
                      <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px] tabular-nums">
                        {file.additions !== undefined ? <span className="text-success">+{file.additions}</span> : null}
                        {file.deletions !== undefined ? <span className="text-danger">−{file.deletions}</span> : null}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Dialog
          open={action !== null}
          title={
            action === 'cherry-pick'
              ? 'Cherry-pick commit'
              : action === 'revert'
                ? 'Revert commit'
                : 'Reset to commit'
          }
          description={`${selected.shortOid} · ${selected.subject}`}
          onClose={() => { if (!actionBusy) setAction(null) }}
          footer={(
            <>
              <Button variant="ghost" disabled={actionBusy} onClick={() => setAction(null)}>{t('Cancel')}</Button>
              <Button
                variant="primary"
                tone={action === 'revert' || action === 'reset' ? 'danger' : 'neutral'}
                loading={actionBusy}
                onClick={() => void runCommitAction()}
              >
                {action === 'cherry-pick' ? 'Cherry-pick' : action === 'revert' ? 'Revert' : 'Reset'}
              </Button>
            </>
          )}
        >
          <div className="space-y-2">
            {action === 'cherry-pick' ? (
              <p className="text-[11.5px] leading-relaxed text-muted">
                Apply this commit's changes to the current branch as a new commit.
              </p>
            ) : action === 'revert' ? (
              <p className="text-[11.5px] leading-relaxed text-muted">
                Create a new commit that undoes this commit's changes.
              </p>
            ) : (
              <>
                <p className="text-[11.5px] leading-relaxed text-muted">
                  Move the current branch to this commit.
                </p>
                <Select
                  size="small"
                  value={resetMode}
                  onChange={(event) => setResetMode(event.target.value as GitResetMode)}
                  aria-label={t('Reset mode')}
                >
                  <option value="soft">Soft — keep index and working tree</option>
                  <option value="mixed">Mixed — reset index, keep working tree</option>
                  <option value="hard">Hard — discard index and working tree changes</option>
                </Select>
                {resetMode === 'hard' ? (
                  <p className="text-[10.5px] leading-relaxed text-danger">
                    Hard reset permanently discards staged and unstaged changes.
                  </p>
                ) : null}
              </>
            )}
            {actionError !== null ? <Alert type="error" showIcon message={actionError} /> : null}
          </div>
        </Dialog>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="ic-history-toolbar shrink-0 space-y-2 border-b border-line">
        <div className="flex items-center gap-1">
          <div className="flex items-center gap-0.5 rounded-md border border-line/60 bg-canvas/70 p-0.5">
            {(['all', 'base'] as const).map((entry) => (
              <button
                key={entry}
                type="button"
                aria-pressed={scope === entry}
                disabled={entry === 'base' && (baseOid === null || baseOid === '')}
                title={entry === 'base' ? baseRef ?? 'Base commit' : 'All reachable commits'}
                onClick={() => setScope(entry)}
                className={`rounded-[5px] px-1.5 py-0.5 text-[10px] font-medium transition-[color,background-color,transform] duration-150 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100 ${
                  scope === entry ? 'bg-panel-raised text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.05)]' : 'text-muted hover:text-ink'
                }`}
              >
                {entry === 'all' ? t('All') : t('Session')}
              </button>
            ))}
          </div>
          <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-muted" title={branch}>
            {branch}
            {ahead > 0 ? ` ↑${ahead}` : ''}
            {behind > 0 ? ` ↓${behind}` : ''}
          </span>
          <button
            type="button"
            aria-label={t('Refresh history')}
            title={t('Refresh history')}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={() => setRefreshTick((current) => current + 1)}
          >
            ↻
          </button>
        </div>
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault()
            setPathFilter(pathInput)
          }}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1 rounded border border-line bg-canvas/60 px-1.5 focus-within:border-accent/60">
            <SearchIcon className="h-2.5 w-2.5 shrink-0 text-muted" />
            <Input
              size="small"
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              placeholder={t('Filter path…')}
              spellCheck={false}
              className="h-6 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 font-mono text-[10.5px] shadow-none focus:border-0 focus:ring-0"
            />
          </span>
          {pathFilter !== '' ? (
            <button
              type="button"
              aria-label={t('Clear path filter')}
              className="shrink-0 rounded-md px-1 py-0.5 text-[10px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              onClick={() => {
                setPathInput('')
                setPathFilter('')
              }}
            >
              {t('Clear')}
            </button>
          ) : null}
        </form>
      </div>

      <div
        ref={virtual.scrollRef}
        onScroll={virtual.onScroll}
        className="ic-history-list min-h-0 flex-1 overflow-y-auto"
      >
        {loading && commits.length === 0 ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label={t('Loading…')}>
            {[0, 1, 2, 3, 4, 5].map((row) => (
              <div key={row} className="space-y-1.5">
                <div className="h-3 w-3/4 animate-pulse rounded bg-panel-raised/60" />
                <div className="h-2 w-1/2 animate-pulse rounded bg-panel-raised/40" />
              </div>
            ))}
          </div>
        ) : error !== null ? (
          <div className="p-3">
            <Alert type="error" showIcon message={error} />
          </div>
        ) : commits.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-[11.5px] font-medium text-ink">{t('No commits found')}</p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
              {pathFilter !== ''
                ? `No commits touch ${pathFilter}.`
                : scope === 'base'
                  ? 'No commits since the session base.'
                  : 'This worktree has no history yet.'}
            </p>
          </div>
        ) : (
          <ul style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }}>
            {visibleCommits.map((commit, offset) => {
              const index = virtual.start + offset
              return (
                <HistoryCommitRow
                  key={commit.oid}
                  commit={commit}
                  last={index === commits.length - 1}
                  rowHeight={rowHeight}
                  onSelect={onSelectCommit}
                />
              )
            })}
          </ul>
        )}
        {hasMore && !loading ? (
          <div className="border-t border-line px-3 py-2">
            <Button size="sm" variant="ghost" onClick={() => void loadMore()}>
              {t('Load more')}
            </Button>
          </div>
        ) : null}
        {loading && commits.length > 0 ? (
          <p className="px-3 py-2 text-center text-[10px] text-muted">Loading…</p>
        ) : null}
        {headOid !== '' ? (
          <p className="px-3 py-2 text-center font-mono text-[8.5px] text-muted/60">
            HEAD {shortRevision(headOid)}
          </p>
        ) : null}
      </div>
    </div>
  )
}
