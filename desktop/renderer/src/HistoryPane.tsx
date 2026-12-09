import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { gitCommitDetail, gitLog, gitRevisionFileDiff } from '@shared/client/api/git'
import type {
  GitCommitDetail,
  GitCommitFile,
  GitDiff,
  GitLog,
  GitLogEntry,
} from '@shared/client/types/git'
import type { Worktree } from '@shared/client/types/worktree'
import { DiffLines } from './DiffLines'

interface HistoryPaneProps {
  hostId: string | null
  worktree: Worktree | null
  commitTick: number
}

const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const PAGE_SIZE = 30

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function formatAge(seconds: number): string {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds)
  if (elapsed < 60) return 'just now'
  if (elapsed < 3600) return `${Math.floor(elapsed / 60)}m ago`
  if (elapsed < 86400) return `${Math.floor(elapsed / 3600)}h ago`
  if (elapsed < 86400 * 30) return `${Math.floor(elapsed / 86400)}d ago`
  if (elapsed < 86400 * 365) return `${Math.floor(elapsed / (86400 * 30))}mo ago`
  return `${Math.floor(elapsed / (86400 * 365))}y ago`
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

function statusClass(status: string): string {
  if (status === 'added') return 'text-success'
  if (status === 'deleted') return 'text-danger'
  if (status === 'renamed' || status === 'copied') return 'text-accent'
  return 'text-warning'
}

function commitBody(body: string | undefined, subject: string): string {
  const trimmed = (body ?? '').trim()
  if (trimmed === '' || trimmed === subject) return ''
  if (trimmed.startsWith(subject)) return trimmed.slice(subject.length).trim()
  return trimmed
}

export function HistoryPane({ hostId, worktree, commitTick }: HistoryPaneProps) {
  const [log, setLog] = useState<GitLog | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedOid, setSelectedOid] = useState('')
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [selectedFile, setSelectedFile] = useState<GitCommitFile | null>(null)
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    if (!hostId || !worktree) {
      setLog(null)
      setDetail(null)
      setSelectedOid('')
      setSelectedFile(null)
      setDiff(null)
      return
    }
    let alive = true
    setLoading(true)
    setError(null)
    gitLog(hostId, worktree.id, { limit: PAGE_SIZE })
      .then((result) => {
        if (!alive) return
        setLog(result)
        setSelectedOid((current) => {
          if (current && result.commits.some((commit) => commit.oid === current)) return current
          return result.commits[0]?.oid ?? ''
        })
      })
      .catch((cause) => {
        if (alive) setError(errorText(cause, 'History could not be loaded.'))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [hostId, worktree?.id, refreshTick, commitTick])

  useEffect(() => {
    if (!hostId || !worktree || selectedOid.length === 0) {
      setDetail(null)
      setSelectedFile(null)
      setDiff(null)
      return
    }
    let alive = true
    setDetailLoading(true)
    setError(null)
    gitCommitDetail(hostId, worktree.id, selectedOid)
      .then((result) => {
        if (!alive) return
        setDetail(result)
        setSelectedFile(result.files[0] ?? null)
      })
      .catch((cause) => {
        if (alive) setError(errorText(cause, 'The commit could not be loaded.'))
      })
      .finally(() => {
        if (alive) setDetailLoading(false)
      })
    return () => {
      alive = false
    }
  }, [hostId, worktree?.id, selectedOid])

  useEffect(() => {
    if (!hostId || !worktree || !detail || !selectedFile) {
      setDiff(null)
      return
    }
    let alive = true
    setDiff(null)
    setDiffLoading(true)
    gitRevisionFileDiff(hostId, worktree.id, {
      from: detail.parentOid !== undefined && detail.parentOid !== '' ? detail.parentOid : EMPTY_TREE_OID,
      to: detail.oid,
      path: selectedFile.path,
      ...(selectedFile.oldPath !== undefined ? { oldPath: selectedFile.oldPath } : {}),
    })
      .then((result) => {
        if (alive) setDiff(result)
      })
      .catch((cause) => {
        if (alive) setError(errorText(cause, 'The file diff could not be loaded.'))
      })
      .finally(() => {
        if (alive) setDiffLoading(false)
      })
    return () => {
      alive = false
    }
  }, [hostId, worktree?.id, detail?.oid, selectedFile?.path])

  async function loadMore(): Promise<void> {
    if (!hostId || !worktree || !log || !log.hasMore || loadingMore) return
    setLoadingMore(true)
    setError(null)
    try {
      const result = await gitLog(hostId, worktree.id, { limit: PAGE_SIZE, skip: log.nextSkip })
      setLog((current) => current === null ? result : {
        ...result,
        commits: [...current.commits, ...result.commits],
      })
    } catch (cause) {
      setError(errorText(cause, 'More history could not be loaded.'))
    } finally {
      setLoadingMore(false)
    }
  }

  const commits: GitLogEntry[] = log?.commits ?? []
  const body = detail ? commitBody(detail.body, detail.subject) : ''

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-[0_0_40%] flex-col border-b border-line">
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
          <span className="text-[11px] font-medium text-muted">History</span>
          <span className="min-w-0 truncate font-mono text-[10px] text-faint">{worktree?.branch ?? ''}</span>
          <button
            type="button"
            onClick={() => setRefreshTick((value) => value + 1)}
            disabled={!hostId || !worktree || loading}
            className="ml-auto grid h-6 w-6 place-items-center rounded text-[12px] text-muted transition-colors hover:bg-panel hover:text-ink disabled:pointer-events-none disabled:opacity-40"
            aria-label="Refresh history"
            title="Refresh history"
          >
            ↻
          </button>
          <span className="shrink-0 text-[10px] text-faint">{log ? `${commits.length}${log.hasMore ? '+' : ''}` : ''}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1">
          {!worktree ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">No worktree selected.</p>
          ) : loading && log === null ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">Loading history…</p>
          ) : commits.length === 0 ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">No commits yet.</p>
          ) : (
            <>
              {commits.map((commit) => {
                const active = commit.oid === selectedOid
                return (
                  <button
                    key={commit.oid}
                    type="button"
                    onClick={() => setSelectedOid(commit.oid)}
                    aria-current={active ? 'true' : undefined}
                    className={`flex w-full flex-col gap-0.5 rounded px-2 py-1 text-left ${
                      active ? 'bg-panel' : 'hover:bg-panel'
                    }`}
                  >
                    <span className="w-full truncate text-[11px] text-ink">{commit.subject}</span>
                    <span className="flex items-center gap-1.5 text-[9.5px] text-faint">
                      <span className="font-mono">{commit.shortOid}</span>
                      <span>{formatAge(commit.authoredAt)}</span>
                      {commit.refs?.[0] ? <span className="truncate text-accent">{commit.refs[0]}</span> : null}
                    </span>
                  </button>
                )
              })}
              {log?.hasMore ? (
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="mt-1 w-full rounded px-2 py-1 text-left text-[10.5px] text-muted hover:bg-panel hover:text-ink disabled:opacity-40"
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {error !== null ? (
          <div className="border-b border-[var(--ic-red)] bg-[var(--ic-red-soft)] px-2 py-1 text-[10.5px] text-[var(--ic-red)]">
            {error}
          </div>
        ) : null}
        {detailLoading ? (
          <p className="p-2 text-[11px] text-faint">Loading commit…</p>
        ) : detail === null ? (
          <p className="p-2 text-[11px] text-faint">Select a commit.</p>
        ) : (
          <>
            <div className="shrink-0 border-b border-line px-2 py-1.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] text-muted">{detail.shortOid}</span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-ink">{detail.subject}</span>
              </div>
              <div className="mt-0.5 truncate text-[9.5px] text-faint">
                {detail.author} · {formatDate(detail.authoredAt)} · +{detail.additions} −{detail.deletions}
              </div>
              {body.length > 0 ? (
                <p className="mt-1 max-h-12 overflow-hidden whitespace-pre-wrap text-[10px] leading-4 text-muted">{body}</p>
              ) : null}
            </div>
            <div className="max-h-[132px] shrink-0 overflow-auto border-b border-line p-1">
              {detail.files.length === 0 ? (
                <p className="px-2 py-1 text-[10.5px] text-faint">No file changes.</p>
              ) : (
                detail.files.map((file) => {
                  const active = selectedFile?.path === file.path
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => setSelectedFile(file)}
                      aria-current={active ? 'true' : undefined}
                      className={`flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[10.5px] ${
                        active ? 'bg-panel' : 'hover:bg-panel'
                      }`}
                    >
                      <span className={`w-3 shrink-0 text-center font-mono text-[9px] ${statusClass(file.status)}`}>
                        {statusLetter(file.status)}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-muted">{file.path}</span>
                      {file.additions !== undefined || file.deletions !== undefined ? (
                        <span className="shrink-0 font-mono text-[9px]">
                          <span className="text-accent">+{file.additions ?? 0}</span>{' '}
                          <span className="text-[var(--ic-red)]">−{file.deletions ?? 0}</span>
                        </span>
                      ) : null}
                    </button>
                  )
                })
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              {diffLoading ? (
                <p className="p-2 text-[10.5px] text-faint">Loading diff…</p>
              ) : selectedFile === null ? (
                <p className="p-2 text-[10.5px] text-faint">Select a file in the commit.</p>
              ) : (
                <DiffLines diff={diff} />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
