import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listBranches, type BranchInfo } from '@shared/client/api/branches'
import { gitCommitDetail, gitLog } from '@shared/client/api/git'
import {
  getWorktreeStatusStore,
  resetWorktreeStatusStore,
  useWorktreeStatus,
} from '@shared/workbench/worktree-status-store'
import {
  abortGitOperation,
  amendCommit,
  commitChanges,
  continueGitOperation,
  discardPaths,
  fetchRemote,
  gitOperationState,
  listRemotes,
  mergeRef,
  publishBranch,
  pullBranch,
  pushBranch,
  pushTo,
  resolveConflict,
  stagePaths,
  unstagePaths,
} from '@shared/client/api/scm'
import type { GitStatusEntry } from '@shared/client/types/git'
import type {
  GitBatchResult,
  GitOperationKind,
  GitPathTarget,
  GitRemote,
} from '@shared/client/types/scm'
import { Alert, Button, Checkbox, Dialog, Input, Menu, Select, Textarea } from '@shared/ui'
import { BranchIcon, MoreIcon, ReviewIcon, SparklesIcon } from '@shared/workbench/icons'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { shortRevision } from '@shared/workbench/files/git-revisions'
import { useVirtualWindow } from '@shared/workbench/files/use-virtual-window'
import { inspectorListRowHeight } from '@shared/workbench/files/virtual-window'
import { suggestCommitMessage } from '@shared/workbench/scm/commit-message'
import { ReviewNotesShelf } from '@shared/workbench/review/ReviewNotesShelf'
import { threadState } from '@shared/workbench/review/review-state'
import { useReviewSnapshot } from '@shared/workbench/review/review-store'
import { translate as tr, useT } from '@shared/i18n'

interface ChangesPanelProps {
  identity: WorktreeTabIdentity
  /** Known branch name, shown while the first status read is in flight. */
  branch?: string
  onOpenDiff: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  onOpenFile: (identity: WorktreeTabIdentity, path: string) => void
  onOpenHistory: () => void
  onReviewAll?: (identity: WorktreeTabIdentity) => void
  onGitChanged?: () => void
  activeSessionId?: string | null
}

type DiscardRequest = {
  targets: GitPathTarget[]
  label: string
  detail: string
}

const DRAFT_PREFIX = 'icode.web.scm.message.'
const COMPOSER_HEIGHT_KEY = 'icode.web.scm.composerHeight'
const COMPOSER_MIN_HEIGHT = 112
const COMPOSER_DEFAULT_HEIGHT = 148
const COMPOSER_MAX_HEIGHT = 420

function maxComposerHeight(): number {
  if (typeof window === 'undefined') return COMPOSER_MAX_HEIGHT
  return Math.max(
    COMPOSER_MIN_HEIGHT,
    Math.min(COMPOSER_MAX_HEIGHT, Math.max(240, Math.round(window.innerHeight * 0.5))),
  )
}

function clampComposerHeight(value: number): number {
  return Math.min(maxComposerHeight(), Math.max(COMPOSER_MIN_HEIGHT, Math.round(value)))
}

function readComposerHeight(): number {
  try {
    const stored = Number(window.localStorage.getItem(COMPOSER_HEIGHT_KEY))
    if (Number.isFinite(stored) && stored > 0) return clampComposerHeight(stored)
  } catch {
    // Per-browser layout preference only.
  }
  return COMPOSER_DEFAULT_HEIGHT
}

const STATUS_LABEL: Record<string, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  unmerged: 'U',
  untracked: 'U',
}
const STATUS_TONE: Record<string, string> = {
  added: 'text-success',
  modified: 'text-warning',
  deleted: 'text-danger',
  renamed: 'text-accent',
  copied: 'text-accent',
  unmerged: 'text-danger',
  untracked: 'text-muted',
}

function draftKey(identity: WorktreeTabIdentity): string {
  return `${DRAFT_PREFIX}${identity.hostId}:${identity.worktreeId}`
}

function readDraft(identity: WorktreeTabIdentity): string {
  try {
    return window.localStorage.getItem(draftKey(identity)) ?? ''
  } catch {
    return ''
  }
}

/** Clears the shared worktree status cache (used by tests). */
export function clearChangesPanelStatusCache(): void {
  resetWorktreeStatusStore()
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function targetFor(entry: GitStatusEntry, conflicted = false): GitPathTarget {
  return {
    path: entry.path,
    ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
    area: entry.area,
    status: entry.status,
    ...(conflicted ? { conflicted: true } : {}),
  }
}

function statusLetter(entry: GitStatusEntry): string {
  if (entry.area === 'conflicted') return 'U'
  if (entry.area === 'untracked') return 'U'
  return STATUS_LABEL[entry.status] ?? (entry.code.trim().charAt(0) || 'M')
}

function statusTone(entry: GitStatusEntry): string {
  if (entry.area === 'conflicted') return 'text-danger'
  if (entry.area === 'untracked') return 'text-muted'
  return STATUS_TONE[entry.status] ?? 'text-warning'
}

function statusTitle(entry: GitStatusEntry): string {
  if (entry.area === 'conflicted') return tr('Conflict')
  if (entry.area === 'untracked') return tr('Untracked')
  switch (entry.status) {
    case 'added':
      return tr('Added')
    case 'deleted':
      return tr('Deleted')
    case 'renamed':
      return tr('Renamed')
    case 'copied':
      return tr('Copied')
    default:
      return tr('Modified')
  }
}

function operationLabel(operation: GitOperationKind): string {
  switch (operation) {
    case 'merge':
      return tr('Merge')
    case 'rebase':
      return tr('Rebase')
    case 'cherry-pick':
      return tr('Cherry-pick')
    case 'revert':
      return tr('Revert')
    case 'bisect':
      return tr('Bisect')
    default:
      return tr('Git operation')
  }
}

interface ThreadCounts {
  pending: number
  sent: number
  resolved: number
}

type ChangeGroupKey = 'conflicted' | 'staged' | 'unstaged' | 'untracked'

type ChangeListRow =
  | {
      kind: 'group'
      key: ChangeGroupKey
      title: string
      count: number
      action: { label: string; kind: 'unstage-all' | 'stage-unstaged' | 'stage-untracked' } | null
    }
  | { kind: 'entry'; entry: GitStatusEntry; groupKey: ChangeGroupKey }

function threadBadgeForPath(
  counts: ReadonlyMap<string, ThreadCounts> | undefined,
  path: string,
  t: ReturnType<typeof useT>,
): { count: number; tone: 'pending' | 'sent' | 'resolved'; title: string } | null {
  const entry = counts?.get(path)
  if (entry === undefined) return null
  const open = entry.pending + entry.sent
  if (open > 0) {
    return {
      count: open,
      tone: entry.pending > 0 ? 'pending' : 'sent',
      title: t('{pending} pending · {sent} sent · {resolved} resolved', {
        pending: entry.pending,
        sent: entry.sent,
        resolved: entry.resolved,
      }),
    }
  }
  if (entry.resolved > 0) {
    return {
      count: entry.resolved,
      tone: 'resolved',
      title: t('{pending} pending · {sent} sent · {resolved} resolved', {
        pending: 0,
        sent: 0,
        resolved: entry.resolved,
      }),
    }
  }
  return null
}

const ChangeRow = memo(function ChangeRow({
  entry,
  rowHeight,
  busy,
  threadCounts,
  onOpen,
  onResolve,
  onStage,
  onMenu,
}: {
  entry: GitStatusEntry
  rowHeight: number
  busy: boolean
  threadCounts: ReadonlyMap<string, ThreadCounts>
  onOpen: (entry: GitStatusEntry) => void
  onResolve: (entry: GitStatusEntry) => void
  onStage: (entry: GitStatusEntry, staged: boolean) => void
  onMenu: (event: ReactMouseEvent<HTMLElement>, entry: GitStatusEntry) => void
}) {
  const t = useT()
  const conflictedEntry = entry.area === 'conflicted'
  const stagedEntry = entry.area === 'staged'
  const threadBadge = threadBadgeForPath(threadCounts, entry.path, t)
  return (
    <li
      className="ic-scm-row group flex w-full items-center gap-2"
      style={{ height: `${String(rowHeight)}px` }}
    >
      <button
        type="button"
        data-scm-row={entry.path}
        className="ic-scm-row-main flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left transition-opacity duration-100 ease-out active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        onClick={() => onOpen(entry)}
      >
        <span
          aria-label={statusTitle(entry)}
          title={statusTitle(entry)}
          className={`ic-scm-status w-2.5 shrink-0 text-center font-mono text-[10px] ${statusTone(entry)}`}
        >
          {statusLetter(entry)}
        </span>
        <span className="ic-scm-path min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" dir="auto" title={entry.path}>
          {entry.oldPath !== undefined && entry.oldPath !== entry.path
            ? `${entry.oldPath} → ${entry.path}`
            : entry.path}
        </span>
        {threadBadge !== null ? (
          <span
            className={`ic-chip inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-medium leading-none ${
              threadBadge.tone === 'pending'
                ? 'bg-warning/10 text-warning'
                : threadBadge.tone === 'sent'
                  ? 'bg-blue/10 text-blue'
                  : 'bg-success/10 text-success'
            }`}
            title={threadBadge.title}
            data-review-thread-badge={entry.path}
          >
            <ReviewIcon className="h-2.5 w-2.5" />
            {threadBadge.count}
          </span>
        ) : null}
        {entry.binary === true ? (
          <span className="shrink-0 text-[9px] text-muted">bin</span>
        ) : (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[9px] tabular-nums">
            {entry.additions !== undefined && entry.additions > 0 ? <span className="text-success">+{entry.additions}</span> : null}
            {entry.deletions !== undefined && entry.deletions > 0 ? <span className="text-danger">−{entry.deletions}</span> : null}
          </span>
        )}
      </button>
      <span className="flex shrink-0 items-center gap-0.5">
        {conflictedEntry ? (
          <button
            type="button"
            aria-label={t('Mark {path} resolved', { path: entry.path })}
            title={t('Mark resolved (stage the file)')}
            disabled={busy}
            className="ic-row-action inline-flex h-5 w-5 items-center justify-center rounded text-[10px] text-success transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100"
            onClick={() => onResolve(entry)}
          >
            ✓
          </button>
        ) : (
          <button
            type="button"
            aria-label={stagedEntry ? t('Unstage {path}', { path: entry.path }) : t('Stage {path}', { path: entry.path })}
            title={stagedEntry ? t('Unstage') : t('Stage')}
            disabled={busy}
            className="ic-row-action inline-flex h-5 w-5 items-center justify-center rounded font-mono text-[11px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100"
            onClick={() => onStage(entry, stagedEntry)}
          >
            {stagedEntry ? '−' : '+'}
          </button>
        )}
        <button
          type="button"
          aria-label={t('Actions for {path}', { path: entry.path })}
          className="ic-row-action ic-row-menu inline-flex h-5 w-5 items-center justify-center rounded text-muted opacity-60 transition-[opacity,background-color,color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent sm:opacity-0 sm:group-hover:opacity-100"
          onClick={(event) => onMenu(event, entry)}
        >
          <MoreIcon />
        </button>
      </span>
    </li>
  )
})

/**
 * Source Control: working-tree groups, staging, commit/amend, operation state,
 * and the network/merge actions that surround a commit. The center diff tabs
 * own hunk-level staging; this panel owns path-level actions and sync.
 */
export function ChangesPanel({
  identity,
  branch = '',
  onOpenDiff,
  onOpenFile,
  onOpenHistory,
  onReviewAll,
  onGitChanged,
  activeSessionId = null,
}: ChangesPanelProps) {
  const t = useT()
  const statusSnapshot = useWorktreeStatus(identity, { includeStats: true, refreshOnMount: true })
  const status = statusSnapshot.status
  const reviewSnapshot = useReviewSnapshot(identity)
  const threadCountsByPath = useMemo(() => {
    const map = new Map<string, ThreadCounts>()
    for (const thread of reviewSnapshot.threads) {
      const keys = new Set([thread.filePath, ...(thread.oldPath !== undefined ? [thread.oldPath] : [])])
      const state = threadState(thread)
      for (const key of keys) {
        const counts = map.get(key) ?? { pending: 0, sent: 0, resolved: 0 }
        counts[state] += 1
        map.set(key, counts)
      }
    }
    return map
  }, [reviewSnapshot.threads])

  const [operation, setOperation] = useState<GitOperationKind>('')
  const [operationLoading, setOperationLoading] = useState(true)
  const [remotes, setRemotes] = useState<GitRemote[]>([])
  const [actionError, setActionError] = useState<string | null>(null)
  const error = actionError ?? statusSnapshot.error
  const loading = status === null && (statusSnapshot.loading || operationLoading)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState(() => readDraft(identity))
  const [amend, setAmend] = useState(false)
  const [commitAll, setCommitAll] = useState(false)
  const [composerHeight, setComposerHeight] = useState(readComposerHeight)
  const [composerResizing, setComposerResizing] = useState(false)
  const composerDrag = useRef<{ startY: number; startHeight: number } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; element: HTMLElement } | null>(null)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; element: HTMLElement; entry: GitStatusEntry } | null>(null)
  const [discardRequest, setDiscardRequest] = useState<DiscardRequest | null>(null)
  const [abortOpen, setAbortOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [branches, setBranches] = useState<BranchInfo[]>([])
  const [mergeBranch, setMergeBranch] = useState('')
  const [mergeLoading, setMergeLoading] = useState(false)
  const [pushToOpen, setPushToOpen] = useState(false)
  const [pushRemote, setPushRemote] = useState('')
  const [pushRemoteBranch, setPushRemoteBranch] = useState('')
  const sequence = useRef(0)
  const inFlight = useRef(false)
  const queued = useRef(false)
  const mounted = useRef(true)
  const loadRef = useRef<(quiet?: boolean) => Promise<void>>(async () => undefined)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const load = useCallback(async (quiet = false): Promise<void> => {
    if (inFlight.current) {
      queued.current = true
      return
    }
    inFlight.current = true
    const request = ++sequence.current
    if (!quiet) setOperationLoading(true)
    try {
      const [nextOperation] = await Promise.all([
        gitOperationState(identity.hostId, identity.worktreeId),
        getWorktreeStatusStore().refresh(identity, { includeStats: true }),
      ])
      if (request !== sequence.current || !mounted.current) return
      setOperation(nextOperation)
      setActionError(null)
    } catch (cause) {
      if (request !== sequence.current || !mounted.current) return
      setActionError(errorText(cause, t('Unable to read Git status.')))
    } finally {
      inFlight.current = false
      if (mounted.current && request === sequence.current) setOperationLoading(false)
      if (mounted.current && queued.current) {
        queued.current = false
        void loadRef.current(true)
      }
    }
  }, [identity, t])

  loadRef.current = load

  useEffect(() => {
    let cancelled = false
    setOperationLoading(true)
    void gitOperationState(identity.hostId, identity.worktreeId)
      .then((nextOperation) => {
        if (cancelled) return
        setOperation(nextOperation)
        setOperationLoading(false)
      })
      .catch(() => {
        if (!cancelled) setOperationLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [identity.hostId, identity.worktreeId])

  useEffect(() => {
    let cancelled = false
    void listRemotes(identity.hostId, identity.worktreeId)
      .then((result) => {
        if (cancelled) return
        setRemotes(result)
        const preferred = result.find((remote) => remote.name === 'origin') ?? result[0]
        setPushRemote((current) => current !== '' ? current : preferred?.name ?? '')
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [identity.hostId, identity.worktreeId])

  useEffect(() => {
    try {
      window.localStorage.setItem(draftKey(identity), message)
    } catch {
      // Per-browser draft only.
    }
  }, [identity, message])

  const staged = status?.staged ?? []
  const unstaged = status?.unstaged ?? []
  const untracked = status?.untracked ?? []
  const conflicted = status?.conflicted ?? []
  const changeTargets = useMemo(
    () => [...unstaged.map((entry) => targetFor(entry)), ...untracked.map((entry) => targetFor(entry))],
    [unstaged, untracked],
  )
  const stagedTargets = useMemo(() => staged.map((entry) => targetFor(entry)), [staged])
  const commitEntries = useMemo(
    () => [...staged, ...unstaged, ...untracked].filter((entry) => entry.area !== 'conflicted'),
    [staged, unstaged, untracked],
  )
  const messageEntries = amend
    ? staged
    : commitAll
      ? commitEntries
      : staged.length > 0
        ? staged
        : commitEntries
  const canGenerateMessage =
    busy === null && conflicted.length === 0 && messageEntries.length > 0
  const totalChanges = unstaged.length + untracked.length + staged.length + conflicted.length
  const canCommit =
    status !== null &&
    message.trim() !== '' &&
    conflicted.length === 0 &&
    (staged.length > 0 || amend || (commitAll && changeTargets.length > 0))
  const listRows = useMemo<ChangeListRow[]>(() => {
    const out: ChangeListRow[] = []
    const groups: Array<{
      key: ChangeGroupKey
      title: string
      entries: GitStatusEntry[]
      action: Extract<ChangeListRow, { kind: 'group' }>['action']
    }> = [
      { key: 'conflicted', title: t('Conflicts'), entries: conflicted, action: null },
      {
        key: 'staged',
        title: t('Staged'),
        entries: staged,
        action: { label: t('Unstage all'), kind: 'unstage-all' },
      },
      {
        key: 'unstaged',
        title: t('Changes'),
        entries: unstaged,
        action: { label: t('Stage all'), kind: 'stage-unstaged' },
      },
      {
        key: 'untracked',
        title: t('Untracked'),
        entries: untracked,
        action: { label: t('Stage all'), kind: 'stage-untracked' },
      },
    ]
    for (const group of groups) {
      if (group.entries.length === 0) continue
      out.push({
        kind: 'group',
        key: group.key,
        title: group.title,
        count: group.entries.length,
        action: group.action,
      })
      for (const entry of group.entries) {
        out.push({ kind: 'entry', entry, groupKey: group.key })
      }
    }
    return out
  }, [conflicted, staged, t, unstaged, untracked])
  const rowHeight = inspectorListRowHeight()
  const virtual = useVirtualWindow({ rowCount: listRows.length, rowHeight })
  const visibleRows = useMemo(
    () => listRows.slice(virtual.start, virtual.end),
    [listRows, virtual.end, virtual.start],
  )

  function announceBatch(result: GitBatchResult, action: string): void {
    const failed = result.outcomes.filter((outcome) => outcome.outcome === 'failed')
    if (failed.length > 0) {
      setActionError(failed.map((outcome) => `${outcome.path}: ${outcome.reason ?? 'failed'}`).join(' · '))
      setNotice(null)
      return
    }
    if (result.applied > 0) setNotice(`${action} ${String(result.applied)}.`)
    setActionError(null)
  }

  async function runBatch(action: string, work: () => Promise<GitBatchResult>): Promise<void> {
    if (busy !== null) return
    setBusy(action)
    setActionError(null)
    setNotice(null)
    try {
      announceBatch(await work(), action)
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('The Git operation failed.')))
    } finally {
      setBusy(null)
    }
  }

  function stage(entries: GitPathTarget[]): void {
    if (entries.length === 0) return
    void runBatch(t('Stage'), () => stagePaths(identity.hostId, identity.worktreeId, entries))
  }

  function unstage(entries: GitPathTarget[]): void {
    if (entries.length === 0) return
    void runBatch(t('Unstage'), () => unstagePaths(identity.hostId, identity.worktreeId, entries))
  }

  async function resolve(entry: GitStatusEntry): Promise<void> {
    if (busy !== null) return
    setBusy(`resolve:${entry.path}`)
    setActionError(null)
    setNotice(null)
    try {
      await resolveConflict(identity.hostId, identity.worktreeId, entry.path)
      setNotice(t('Resolved {path}.', { path: entry.path }))
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to mark the conflict resolved.')))
    } finally {
      setBusy(null)
    }
  }

  async function confirmDiscard(): Promise<void> {
    const request = discardRequest
    if (request === null || status === null) return
    setDiscardRequest(null)
    await runBatch(t('Discard'), () =>
      discardPaths(identity.hostId, identity.worktreeId, request.targets, status.revision))
  }

  function requestDiscard(targets: GitPathTarget[], label: string, detail: string): void {
    if (targets.length === 0) return
    setDiscardRequest({ targets, label, detail })
  }

  async function toggleAmend(): Promise<void> {
    if (amend) {
      setAmend(false)
      setMessage('')
      return
    }
    if (busy !== null) return
    setBusy('amend-load')
    setActionError(null)
    try {
      const page = await gitLog(identity.hostId, identity.worktreeId, { limit: 1 })
      const head = page.commits[0]
      if (head === undefined) throw new Error(t('There is no commit to amend.'))
      const detail = await gitCommitDetail(identity.hostId, identity.worktreeId, head.oid)
      setMessage((detail.body ?? detail.subject).trim())
      setAmend(true)
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to load the last commit.')))
    } finally {
      setBusy(null)
    }
  }

  function commitComposerHeight(next: number): void {
    const clamped = clampComposerHeight(next)
    setComposerHeight(clamped)
    try {
      window.localStorage.setItem(COMPOSER_HEIGHT_KEY, String(clamped))
    } catch {
      // Per-browser layout preference only.
    }
  }

  function generateMessage(): void {
    if (!canGenerateMessage) return
    if (!amend && staged.length === 0 && !commitAll) setCommitAll(true)
    setMessage(suggestCommitMessage({ entries: messageEntries, draft: message }))
  }

  async function commit(): Promise<void> {
    if (!canCommit || busy !== null) return
    setBusy('commit')
    setActionError(null)
    setNotice(null)
    try {
      if (commitAll && !amend && changeTargets.length > 0) {
        const stagedResult = await stagePaths(identity.hostId, identity.worktreeId, changeTargets)
        if (stagedResult.failed > 0) {
          announceBatch(stagedResult, 'Stage')
          await load(true)
          return
        }
      }
      const result = amend
        ? await amendCommit(identity.hostId, identity.worktreeId, message.trim())
        : await commitChanges(identity.hostId, identity.worktreeId, message.trim())
      setNotice(amend ? t('Amended {oid} {subject}', { oid: result.shortOid, subject: result.subject }) : t('Committed {oid} {subject}', { oid: result.shortOid, subject: result.subject }))
      setMessage('')
      setAmend(false)
      setCommitAll(false)
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to commit.')))
    } finally {
      setBusy(null)
    }
  }

  async function networkAction(label: string, work: () => Promise<unknown>): Promise<void> {
    if (busy !== null) return
    setBusy(label)
    setActionError(null)
    setNotice(null)
    try {
      await work()
      setNotice(`${label} finished.`)
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, `${label} failed.`))
    } finally {
      setBusy(null)
    }
  }

  function fetchDefault(): void {
    const remote = remotes.find((entry) => entry.name === 'origin') ?? remotes[0]
    if (remote === undefined) {
      setActionError(t('No remote is configured for this repository.'))
      return
    }
    void networkAction(`Fetch ${remote.name}`, () =>
      fetchRemote(identity.hostId, identity.worktreeId, remote.name))
  }

  function pull(rebase = false): void {
    void networkAction(rebase ? 'Pull (rebase)' : 'Pull', () =>
      pullBranch(identity.hostId, identity.worktreeId, rebase))
  }

  function push(): void {
    if (status === null) return
    if (status.upstream === undefined || status.upstream === '') {
      void networkAction(t('Publish'), () => publishBranch(identity.hostId, identity.worktreeId))
      return
    }
    void networkAction(t('Push'), () => pushBranch(identity.hostId, identity.worktreeId))
  }

  async function openMerge(): Promise<void> {
    setMergeOpen(true)
    setMergeLoading(true)
    setActionError(null)
    try {
      const result = await listBranches(identity.hostId, identity.repoId)
      const candidates = result.filter((branch) => !branch.head && branch.name !== status?.branch)
      setBranches(candidates)
      setMergeBranch(candidates[0]?.name ?? '')
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to list branches.')))
      setMergeOpen(false)
    } finally {
      setMergeLoading(false)
    }
  }

  async function runMerge(): Promise<void> {
    if (mergeBranch === '' || busy !== null) return
    setMergeOpen(false)
    setBusy('merge')
    setActionError(null)
    setNotice(null)
    try {
      const result = await mergeRef(identity.hostId, identity.worktreeId, mergeBranch)
      if (result.conflict) {
        setNotice(t('Merge stopped with {count} conflicted file(s).', { count: result.files?.length ?? 0 }))
      } else {
        setNotice(t('Merged {branch}.', { branch: mergeBranch }))
      }
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to merge.')))
    } finally {
      setBusy(null)
    }
  }

  async function continueOperation(): Promise<void> {
    if (busy !== null) return
    setBusy('continue')
    setActionError(null)
    setNotice(null)
    try {
      const result = await continueGitOperation(identity.hostId, identity.worktreeId)
      if (result.conflict) {
        setActionError(`${operationLabel(operation)}: ${t('Resolve conflicts first')}`)
      } else {
        setNotice(`${operationLabel(operation)} ${t('Continue')}.`)
      }
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to continue the operation.')))
    } finally {
      setBusy(null)
    }
  }

  async function abortOperation(): Promise<void> {
    setAbortOpen(false)
    if (busy !== null) return
    setBusy('abort')
    setActionError(null)
    setNotice(null)
    try {
      await abortGitOperation(identity.hostId, identity.worktreeId)
      setNotice(t('Operation aborted.'))
      await load(true)
      onGitChanged?.()
    } catch (cause) {
      setActionError(errorText(cause, t('Unable to abort the operation.')))
    } finally {
      setBusy(null)
    }
  }

  async function runPushTo(): Promise<void> {
    if (pushRemote === '' || pushRemoteBranch.trim() === '' || busy !== null) return
    setPushToOpen(false)
    await networkAction('Push', () =>
      pushTo(identity.hostId, identity.worktreeId, {
        remote: pushRemote,
        remoteBranch: pushRemoteBranch.trim(),
        ...(status?.branch !== undefined && status.branch !== '' ? { localBranch: status.branch } : {}),
      }))
  }

  function openWorkingDiff(entry: GitStatusEntry): void {
    const scope = entry.area === 'conflicted'
      ? 'conflict'
      : entry.area === 'staged'
        ? 'staged'
        : entry.area === 'untracked'
          ? 'untracked'
          : 'unstaged'
    onOpenDiff(identity, {
      from: '',
      to: '',
      scope,
      path: entry.path,
      ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
    })
  }

  function openRow(entry: GitStatusEntry): void {
    if (entry.area === 'conflicted') onOpenFile(identity, entry.path)
    else openWorkingDiff(entry)
  }

  function openRowMenu(event: ReactMouseEvent<HTMLElement>, entry: GitStatusEntry): void {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    setRowMenu({ x: rect.left, y: rect.bottom + 4, element: event.currentTarget, entry })
  }

  const pushLabel = status?.upstream === undefined || status.upstream === ''
    ? t('Publish')
    : t('Push')
  const menuItems = [
    { key: 'fetch', label: t('Fetch'), onSelect: fetchDefault, disabled: busy !== null || remotes.length === 0 },
    { key: 'pull', label: t('Pull'), onSelect: () => pull(), disabled: busy !== null },
    { key: 'push', label: pushLabel, onSelect: push, disabled: busy !== null || status === null },
    { key: 'push-to', label: t('Push to…'), onSelect: () => { setPushToOpen(true); setPushRemoteBranch(status?.branch ?? '') }, disabled: busy !== null || remotes.length === 0 },
    { key: 'pull-rebase', label: t('Pull (rebase)'), onSelect: () => pull(true), disabled: busy !== null },
    { key: 'merge', label: t('Merge branch…'), separatorBefore: true, onSelect: () => void openMerge(), disabled: busy !== null },
    { key: 'discard-all', label: t('Discard all changes…'), danger: true, separatorBefore: true, disabled: busy !== null || totalChanges === 0, onSelect: () => requestDiscard(
      [...stagedTargets, ...changeTargets],
      'all changes',
      'This permanently discards staged, unstaged, and untracked work in this worktree.',
    ) },
    { key: 'history', label: t('Open history'), separatorBefore: true, onSelect: onOpenHistory },
    { key: 'refresh', label: t('Refresh'), onSelect: () => { void load() } },
  ]

  const rowMenuItems = rowMenu === null ? [] : [
    {
      key: 'diff',
      label: t('Open diff'),
      onSelect: () => openWorkingDiff(rowMenu.entry),
    },
    {
      key: 'file',
      label: t('Open file'),
      onSelect: () => onOpenFile(identity, rowMenu.entry.path),
    },
    ...(rowMenu.entry.area === 'conflicted' ? [{
      key: 'resolve',
      label: t('Mark resolved'),
      onSelect: () => void resolve(rowMenu.entry),
    }] : rowMenu.entry.area === 'staged' ? [{
      key: 'unstage',
      label: t('Unstage'),
      onSelect: () => unstage([targetFor(rowMenu.entry)]),
    }] : [{
      key: 'stage',
      label: t('Stage'),
      onSelect: () => stage([targetFor(rowMenu.entry)]),
    }]),
    ...(rowMenu.entry.area === 'conflicted' ? [] : [{
      key: 'discard',
      label: t('Discard…'),
      danger: true,
      separatorBefore: true,
      onSelect: () => requestDiscard(
        [targetFor(rowMenu.entry)],
        rowMenu.entry.path,
        `This permanently discards changes in ${rowMenu.entry.path}.`,
      ),
    }]),
  ]

  const changeActionsRef = useRef<{
    openRow: (entry: GitStatusEntry) => void
    resolve: (entry: GitStatusEntry) => Promise<void>
    stage: (entry: GitStatusEntry, stagedEntry: boolean) => void
    openRowMenu: (event: ReactMouseEvent<HTMLElement>, entry: GitStatusEntry) => void
  } | null>(null)
  changeActionsRef.current = {
    openRow,
    resolve,
    stage: (entry, stagedEntry) => {
      if (stagedEntry) unstage([targetFor(entry)])
      else stage([targetFor(entry)])
    },
    openRowMenu,
  }
  const rowCallbacks = useMemo(() => ({
    onOpen: (entry: GitStatusEntry) => {
      changeActionsRef.current?.openRow(entry)
    },
    onResolve: (entry: GitStatusEntry) => {
      void changeActionsRef.current?.resolve(entry)
    },
    onStage: (entry: GitStatusEntry, stagedEntry: boolean) => {
      changeActionsRef.current?.stage(entry, stagedEntry)
    },
    onMenu: (event: ReactMouseEvent<HTMLElement>, entry: GitStatusEntry) => {
      changeActionsRef.current?.openRowMenu(event, entry)
    },
  }), [])
  function runGroupAction(kind: 'unstage-all' | 'stage-unstaged' | 'stage-untracked'): void {
    if (kind === 'unstage-all') {
      unstage(stagedTargets)
    } else if (kind === 'stage-unstaged') {
      stage(unstaged.map((entry) => targetFor(entry)))
    } else {
      stage(untracked.map((entry) => targetFor(entry)))
    }
  }

  return (
    <div className="ic-scm-panel flex min-h-0 flex-1 flex-col">
      <div className="ic-scm-header shrink-0 border-b border-line">
        <div className="ic-scm-header-row flex items-center gap-2">
          <span className="ic-scm-header-main flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-muted"><BranchIcon /></span>
              <span className="ic-scm-branch min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" title={status?.branch ?? ''}>
                {status?.branch !== undefined && status.branch !== ''
                  ? status.branch
                  : status?.headOid !== undefined
                    ? shortRevision(status.headOid)
                    : branch !== ''
                      ? branch
                      : loading ? t('Loading…') : '—'}
              </span>
              {status !== null && (status.ahead > 0 || status.behind > 0) ? (
                <span className="shrink-0 font-mono text-[9px] tabular-nums text-muted">
                  {status.ahead > 0 ? `↑${status.ahead}` : ''}
                  {status.behind > 0 ? `↓${status.behind}` : ''}
                </span>
              ) : null}
            </span>
            {status?.upstream !== undefined && status.upstream !== '' ? (
              <span className="ic-scm-upstream min-w-0 truncate font-mono text-[9px] text-muted" title={status.upstream}>
                {status.upstream}
              </span>
            ) : null}
          </span>
          {onReviewAll !== undefined && status !== null && totalChanges > 0 ? (
            <button
              type="button"
              className="ic-inspector-small-button shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-muted transition-colors"
              title={t('Review all changed files')}
              onClick={() => onReviewAll(identity)}
            >
              {t('Review')}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t('Source control actions')}
            title={t('Source control actions')}
            disabled={busy !== null}
            className="ic-inspector-icon-button ml-auto shrink-0"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setMenu({ x: rect.left, y: rect.bottom + 4, element: event.currentTarget })
            }}
          >
            <MoreIcon />
          </button>
        </div>
      </div>

      {operation !== '' ? (
        <div className="ic-scm-operation shrink-0 border-b border-warning/40 bg-warning/10 px-3 py-2 text-[10px] text-warning">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1">{t('{operation} in progress', { operation: operationLabel(operation) })}</span>
            <button
              type="button"
              className="rounded-md border border-warning/40 px-1.5 py-0.5 transition-[background-color,transform] duration-150 ease-out hover:bg-warning/10 active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-warning disabled:opacity-40 disabled:active:scale-100"
              disabled={busy !== null || conflicted.length > 0}
              title={conflicted.length > 0 ? 'Resolve conflicts first' : 'Continue the operation'}
              onClick={() => void continueOperation()}
            >
              {t('Continue')}
            </button>
            <button
              type="button"
              className="rounded-md border border-line px-1.5 py-0.5 text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100"
              disabled={busy !== null}
              onClick={() => setAbortOpen(true)}
            >
              {t('Abort')}
            </button>
          </div>
        </div>
      ) : null}

      {error !== null ? (
        <div className="shrink-0 px-3 py-2">
          <Alert type="error" showIcon message={error} closable onClose={() => setActionError(null)} />
        </div>
      ) : null}
      {notice !== null ? (
        <div className="shrink-0 px-3 py-2">
          <Alert type="success" showIcon message={notice} closable onClose={() => setNotice(null)} />
        </div>
      ) : null}

      <ReviewNotesShelf
        identity={identity}
        onOpenDiff={onOpenDiff}
        activeSessionId={activeSessionId}
        status={status}
      />

      <div
        ref={virtual.scrollRef}
        onScroll={virtual.onScroll}
        className="ic-scm-list min-h-0 flex-1 overflow-y-auto"
      >
        {loading && status === null ? (
          <div className="space-y-2 p-4" aria-busy="true">
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className="h-3 animate-pulse rounded bg-line/50" />
            ))}
          </div>
        ) : status === null ? (
          <div className="ic-inspector-empty flex h-full flex-col items-center justify-center px-5 py-10 text-center">
            <p className="text-[11.5px] font-medium text-ink">{t('No changes to show')}</p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
              {t('Refresh to read the working tree.')}
            </p>
            <Button className="mt-2" size="sm" variant="ghost" onClick={() => void load()}>
              {t('Retry')}
            </Button>
          </div>
        ) : totalChanges === 0 ? (
          <div className="ic-inspector-empty flex h-full flex-col items-center justify-center px-5 py-10 text-center">
            <span
              aria-hidden="true"
              className="inspector-check mb-2.5 grid h-9 w-9 place-items-center rounded-full bg-success/10 text-success"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m5 12.5 4.2 4.2L19 7" />
              </svg>
            </span>
            <p className="text-[11.5px] font-medium text-ink">{t('Working tree clean')}</p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
              {t('There are no staged, unstaged, or untracked changes.')}
            </p>
          </div>
        ) : (
          <div style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }}>
            {visibleRows.map((item) => {
              if (item.kind === 'group') {
                return (
                  <div
                    key={`group:${item.key}`}
                    data-scm-group={item.key}
                    className="ic-scm-group flex items-center gap-2 px-3"
                    style={{ height: `${String(rowHeight)}px` }}
                  >
                    <h3 className="ic-scm-group-title text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
                      {item.title}
                    </h3>
                    <span className="ic-chip rounded bg-panel-raised px-1.5 py-px font-mono text-[9px] leading-4 tabular-nums text-muted">
                      {item.count}
                    </span>
                    {item.action !== null ? (
                      <button
                        type="button"
                        className="ic-scm-group-action ml-auto rounded-md px-1.5 py-0.5 text-[9.5px] text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100"
                        disabled={busy !== null}
                        onClick={() => runGroupAction(item.action!.kind)}
                      >
                        {item.action.label}
                      </button>
                    ) : null}
                  </div>
                )
              }
              return (
                <ChangeRow
                  key={`${item.groupKey}:${item.entry.area}:${item.entry.path}`}
                  entry={item.entry}
                  rowHeight={rowHeight}
                  busy={busy !== null}
                  threadCounts={threadCountsByPath}
                  {...rowCallbacks}
                />
              )
            })}
          </div>
        )}
      </div>

      <div
        className="scm-composer ic-scm-composer relative flex shrink-0 flex-col border-t border-line bg-panel"
        data-resizing={composerResizing ? 'true' : undefined}
        style={{ height: `${String(composerHeight)}px` }}
      >
        <div
          role="separator"
          aria-label={t('Resize commit message area')}
          aria-orientation="horizontal"
          aria-valuemin={COMPOSER_MIN_HEIGHT}
          aria-valuemax={maxComposerHeight()}
          aria-valuenow={composerHeight}
          aria-valuetext={`${String(composerHeight)}px`}
          tabIndex={0}
          title={t('Drag to resize')}
          className="group absolute inset-x-0 -top-1 z-10 flex h-2 touch-none cursor-row-resize items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            composerDrag.current = { startY: event.clientY, startHeight: composerHeight }
            setComposerResizing(true)
          }}
          onPointerMove={(event) => {
            const current = composerDrag.current
            if (current === null) return
            setComposerHeight(clampComposerHeight(current.startHeight + current.startY - event.clientY))
          }}
          onPointerUp={(event) => {
            const current = composerDrag.current
            if (current === null) return
            composerDrag.current = null
            setComposerResizing(false)
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
            commitComposerHeight(current.startHeight + current.startY - event.clientY)
          }}
          onPointerCancel={() => {
            if (composerDrag.current === null) return
            composerDrag.current = null
            setComposerResizing(false)
            commitComposerHeight(composerHeight)
          }}
          onLostPointerCapture={() => {
            if (composerDrag.current === null) return
            composerDrag.current = null
            setComposerResizing(false)
          }}
          onDoubleClick={() => commitComposerHeight(COMPOSER_DEFAULT_HEIGHT)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            commitComposerHeight(composerHeight + (event.key === 'ArrowUp' ? 16 : -16))
          }}
        >
          <span
            aria-hidden="true"
            className={`rounded-full transition-[height,width,background-color] duration-200 ease-out ${
              composerResizing
                ? 'h-1 w-12 bg-accent'
                : 'h-0.5 w-8 bg-line group-hover:bg-accent/70 group-focus-visible:bg-accent'
            }`}
          />
        </div>
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault()
              void commit()
            }
          }}
          placeholder={amend ? t('Amend message') : t('Commit message')}
          rows={2}
          spellCheck={false}
          aria-label={t('Commit message')}
          className="ic-scm-composer-input min-h-0 flex-1 px-2.5 py-2 text-[12px] leading-relaxed focus:border-accent/60"
        />
        <div className="ic-scm-composer-actions mt-1.5 flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-pressed={amend}
            disabled={busy !== null}
            onClick={() => void toggleAmend()}
            className={`ic-inspector-small-button rounded-md px-1.5 py-0.5 text-[10.5px] transition-[color,background-color,transform] duration-150 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 disabled:active:scale-100 ${
              amend ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'
            }`}
          >
            {t('Amend')}
          </button>
          <button
            type="button"
            aria-label={t('Generate commit message')}
            title={t('Generate commit message')}
            disabled={!canGenerateMessage}
            onClick={generateMessage}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-accent/80 transition-[color,background-color,transform] duration-150 ease-out hover:bg-accent/10 hover:text-accent active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default disabled:text-muted disabled:opacity-35 disabled:hover:bg-transparent disabled:active:scale-100"
          >
            <SparklesIcon className="h-4 w-4" />
          </button>
          {!amend ? (
            <Checkbox
              checked={commitAll}
              disabled={busy !== null}
              onChange={(event) => setCommitAll(event.target.checked)}
              className="ml-1 text-[10px] text-muted"
            >
              {t('Commit all')}
            </Checkbox>
          ) : null}
          <span className="min-w-0 flex-1" />
          <Button
            variant="primary"
            size="sm"
            loading={busy === 'commit'}
            disabled={!canCommit || busy !== null}
            onClick={() => void commit()}
          >
            {amend ? t('Amend commit') : t('Commit')}
          </Button>
        </div>
      </div>

      <Menu
        open={menu !== null}
        anchor={menu === null ? null : { x: menu.x, y: menu.y, element: menu.element }}
        items={menuItems}
        onClose={() => setMenu(null)}
        ariaLabel="Source control actions"
      />

      <Menu
        open={rowMenu !== null}
        anchor={rowMenu === null ? null : { x: rowMenu.x, y: rowMenu.y, element: rowMenu.element }}
        items={rowMenuItems}
        onClose={() => setRowMenu(null)}
        ariaLabel="File actions"
      />

      <Dialog
        open={discardRequest !== null}
        title={t('Discard changes')}
        description={discardRequest?.detail}
        onClose={() => setDiscardRequest(null)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDiscardRequest(null)}>{t('Cancel')}</Button>
            <Button variant="primary" tone="danger" onClick={() => void confirmDiscard()}>{t('Discard')}</Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">
          {discardRequest === null
            ? ''
            : t('Discard {label}? Untracked files are deleted permanently.', { label: discardRequest.label })}
        </p>
      </Dialog>

      <Dialog
        open={abortOpen}
        title={`${t('Abort')} ${operationLabel(operation)}?`}
        description={t('The in-progress Git operation is rolled back to its starting state.')}
        onClose={() => setAbortOpen(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAbortOpen(false)}>{t('Cancel')}</Button>
            <Button variant="primary" tone="danger" onClick={() => void abortOperation()}>{t('Abort')}</Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">
          {t('Work created during this operation will be rolled back.')}
        </p>
      </Dialog>

      <Dialog
        open={mergeOpen}
        title={t('Merge branch')}
        description={t('Merge a local branch into the current branch.')}
        onClose={() => setMergeOpen(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setMergeOpen(false)}>{t('Cancel')}</Button>
            <Button
              variant="primary"
              loading={busy === 'merge'}
              disabled={mergeBranch === '' || mergeLoading}
              onClick={() => void runMerge()}
            >
              {t('Merge')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          <p className="text-[11px] leading-relaxed text-muted">
            {t('Current branch: {branch}', { branch: status?.branch || t('Detached') })} <span className="font-mono text-ink">{status?.branch || 'detached HEAD'}</span>
          </p>
          {mergeLoading ? (
            <p className="text-[11px] text-muted">{t('Loading branches…')}</p>
          ) : branches.length === 0 ? (
            <p className="text-[11px] text-muted">{t('No other local branches are available.')}</p>
          ) : (
            <Select
              size="small"
              value={mergeBranch}
              onChange={(event) => setMergeBranch(event.target.value)}
              aria-label={t('Branch to merge')}
            >
              {branches.map((branch) => (
                <option key={branch.fullName} value={branch.name}>{branch.name}</option>
              ))}
            </Select>
          )}
        </div>
      </Dialog>

      <Dialog
        open={pushToOpen}
        title={t('Push to remote branch')}
        description={t('Push the current branch to a chosen remote branch.')}
        onClose={() => setPushToOpen(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setPushToOpen(false)}>{t('Cancel')}</Button>
            <Button
              variant="primary"
              loading={busy === 'Push'}
              disabled={pushRemote === '' || pushRemoteBranch.trim() === ''}
              onClick={() => void runPushTo()}
            >
              {t('Push')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          {remotes.length === 0 ? (
            <p className="text-[11px] text-muted">{t('No remote is configured.')}</p>
          ) : (
            <>
              <label className="block text-[10px] text-muted">
                {t('Remote')}
                <Select
                  size="small"
                  value={pushRemote}
                  onChange={(event) => setPushRemote(event.target.value)}
                  aria-label={t('Remote')}
                >
                  {remotes.map((remote) => (
                    <option key={remote.name} value={remote.name}>{remote.name}</option>
                  ))}
                </Select>
              </label>
              <label className="block text-[10px] text-muted">
                {t('Remote branch')}
                <Input
                  size="small"
                  value={pushRemoteBranch}
                  onChange={(event) => setPushRemoteBranch(event.target.value)}
                  spellCheck={false}
                  className="mt-0.5 h-8 font-mono text-[11px]"
                />
              </label>
            </>
          )}
        </div>
      </Dialog>
    </div>
  )
}
