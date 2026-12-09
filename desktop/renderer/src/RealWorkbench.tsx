import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Badge, Button, Dialog } from '@shared/ui'
import { TerminalPane } from '@shared/terminal/TerminalPane'
import { ApiError } from '@shared/client/api/client'
import { gitDiff, gitStatus } from '@shared/client/api/git'
import {
  abortGitOperation,
  commitChanges,
  continueGitOperation,
  discardPaths,
  fetchRemote,
  gitOperationState,
  stagePaths,
  unstagePaths,
} from '@shared/client/api/scm'
import { removeSession, restartSession, resumeSession, stopSession } from '@shared/client/api/sessions'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session, SessionState } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import type { GitDiff, GitStatus, GitStatusArea, GitStatusEntry } from '@shared/client/types/git'
import type { GitBatchResult, GitOperationKind, GitPathTarget } from '@shared/client/types/scm'
import { AddProjectDialog } from './AddProjectDialog'
import { DiffLines } from './DiffLines'
import { FilesPane } from './FilesPane'
import { HistoryPane } from './HistoryPane'
import { MergeWorktreeDialog } from './MergeWorktreeDialog'
import { ProvidersDialog } from './ProvidersDialog'
import { PullBranchDialog } from './PullBranchDialog'
import { ResolveConflictDialog } from './ResolveConflictDialog'
import { PushBranchDialog } from './PushBranchDialog'
import { SearchPane } from './SearchPane'
import { NewSessionDialog } from './NewSessionDialog'
import { NewWorktreeDialog } from './NewWorktreeDialog'
import { RemoveRepoDialog } from './RemoveRepoDialog'
import { RemoveWorktreeDialog } from './RemoveWorktreeDialog'
import { useDesktopData } from './useDesktopData'
import { useRuntimeInfo } from './useRuntimeInfo'
import { TitleBar } from './TitleBar'

function HarnessTile({ harness, size = 30 }: { harness: string; size?: number }) {
  const claude = harness === 'claude'
  return (
    <span
      className="grid shrink-0 place-items-center rounded-[9px] text-[13px] font-semibold text-white"
      style={{
        width: size,
        height: size,
        background: claude ? '#d97757' : '#7a9dff',
      }}
      aria-hidden="true"
    >
      {claude ? 'C' : 'X'}
    </span>
  )
}

function sessionBadge(session: Session) {
  if (session.state === 'live') return { status: 'success' as const, text: 'Live' }
  if (session.state === 'starting') return { status: 'processing' as const, text: 'Starting' }
  if (session.state === 'failed') return { status: 'error' as const, text: 'Failed' }
  return { status: 'default' as const, text: 'Exited' }
}

function Rail({
  host,
  repo,
  worktree,
  hosts,
  repos,
  worktrees,
  sessions,
  activeSession,
  loading,
  onAddProject,
  onNewWorktree,
  onRemoveRepo,
  onRemoveWorktree,
  selectSession,
  selectRepo,
  selectWorktree,
}: {
  host: Host | null
  repo: Repo | null
  worktree: Worktree | null
  hosts: Host[]
  repos: Repo[]
  worktrees: Worktree[]
  sessions: Session[]
  activeSession: Session | null
  loading: boolean
  onAddProject: () => void
  onNewWorktree: (repo: Repo) => void
  onRemoveRepo: (repo: Repo) => void
  onRemoveWorktree: (worktree: Worktree) => void
  selectSession: (id: string) => void
  selectRepo: (id: string) => void
  selectWorktree: (id: string) => void
}) {
  return (
    <aside className="flex min-h-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center justify-between px-3 pb-1 pt-2 text-[11px] font-medium text-faint">
        <span>Local</span>
        <span className="flex items-center gap-2">
          <button
            type="button"
            onClick={onAddProject}
            disabled={!host}
            className="grid h-5 w-5 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:pointer-events-none disabled:opacity-40"
            aria-label="Add project"
            title="Add project"
          >
            +
          </button>
          <span>{loading ? '…' : hosts.length}</span>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-3">
        {loading ? <p className="px-3 py-2 text-[12px] text-muted">Loading local data…</p> : null}

        {!loading && !host ? (
          <p className="px-3 py-2 text-[12px] leading-5 text-muted">No local host connected.</p>
        ) : null}

        {host ? (
          <>
            <div className="flex h-8 items-center gap-2 rounded-md bg-[var(--ic-selected)] px-2 text-[13px]">
              <span className={`h-1.5 w-1.5 rounded-full ${host.online ? 'bg-brand' : 'bg-line-strong'}`} aria-hidden="true" />
              <span className="truncate">{host.name}</span>
              <span className="ml-auto text-[10.5px] text-faint">{host.online ? 'online' : 'offline'}</span>
            </div>

            {!loading && repos.length === 0 ? (
              <div className="mt-1 ml-3 border-l border-line pl-2">
                <p className="px-2 py-1 text-[11.5px] text-muted">No projects yet.</p>
                <button
                  type="button"
                  onClick={onAddProject}
                  className="mx-1 rounded px-2 py-1 text-[11.5px] text-accent hover:bg-[var(--ic-hover)]"
                >
                  Add project
                </button>
              </div>
            ) : null}

            <div className="mt-1 ml-3 border-l border-line pl-2">
              {repos.map((entry) => (
                <div key={entry.id}>
                  <div
                    className={`flex h-8 items-center rounded-md text-[12.5px] ${
                      entry.id === repo?.id ? 'bg-[var(--ic-selected)]' : 'hover:bg-[var(--ic-hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectRepo(entry.id)}
                      aria-current={entry.id === repo?.id ? 'true' : undefined}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left"
                    >
                      <span className="text-faint" aria-hidden="true">▣</span>
                      <span className="truncate">{entry.name}</span>
                      <span className="ml-auto text-[10.5px] text-faint">{entry.defaultBranch}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewWorktree(entry)}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded text-[12px] leading-none text-muted transition-colors hover:bg-panel hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      aria-label={`New worktree in ${entry.name}`}
                      title="New worktree"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveRepo(entry)}
                      className="mr-1 grid h-6 w-6 shrink-0 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel hover:text-danger focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      aria-label={`Remove project ${entry.name}`}
                      title="Remove project"
                    >
                      ×
                    </button>
                  </div>

                  {entry.id === repo?.id ? (
                    <div className="space-y-0.5">
                      {worktrees.map((wt) => (
                        <div key={wt.id}>
                          <div
                            className={`flex h-8 items-center rounded-md text-[12.5px] ${
                              wt.id === worktree?.id ? 'bg-[var(--ic-selected)]' : 'text-muted hover:bg-[var(--ic-hover)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => selectWorktree(wt.id)}
                              aria-current={wt.id === worktree?.id ? 'true' : undefined}
                              className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left"
                            >
                              <span className="text-faint" aria-hidden="true">⑂</span>
                              <span className="truncate">{wt.branch}</span>
                              <span className="ml-auto text-[10.5px] text-faint">
                                {wt.state === 'ready' ? wt.kind : wt.state}
                              </span>
                            </button>
                            {wt.kind === 'managed' ? (
                              <button
                                type="button"
                                onClick={() => onRemoveWorktree(wt)}
                                className="mr-1 grid h-6 w-6 shrink-0 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel hover:text-danger focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                                aria-label={`Remove worktree ${wt.branch}`}
                                title="Remove worktree"
                              >
                                ×
                              </button>
                            ) : null}
                          </div>

                          {wt.id === worktree?.id ? (
                            <div className="space-y-0.5 pl-3">
                              {sessions.length === 0 ? (
                                <p className="px-2 py-1.5 text-[11px] text-faint">No sessions</p>
                              ) : (
                                sessions.map((session) => {
                                  const active = session.id === activeSession?.id
                                  return (
                                    <button
                                      key={session.id}
                                      type="button"
                                      onClick={() => selectSession(session.id)}
                                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                                        active ? 'bg-[var(--ic-selected)]' : 'hover:bg-[var(--ic-hover)]'
                                      }`}
                                      aria-current={active ? 'true' : undefined}
                                    >
                                      <HarnessTile harness={session.harness} size={28} />
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate text-[12.5px]">{session.title}</span>
                                        <span className="block truncate text-[10.5px] text-muted">
                                          {sessionBadge(session).text} · {wt.branch}
                                        </span>
                                      </span>
                                    </button>
                                  )
                                })
                              )}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>

      <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line px-3 text-[11px] text-muted">
        <span className={`h-1.5 w-1.5 rounded-full ${host?.online ? 'bg-brand' : 'bg-line-strong'}`} aria-hidden="true" />
        <span className="truncate">{host ? host.name : 'No host'}</span>
        <span className="ml-auto text-faint">{repo ? `${worktrees.length} wt` : '0 wt'}</span>
      </div>
    </aside>
  )
}

function EmptyState({
  title,
  detail,
  action,
}: {
  title: string
  detail: string
  action?: ReactNode
}) {
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="max-w-[440px] rounded-[14px] border border-line bg-panel p-6 text-center">
        <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-[12px] bg-[var(--ic-accent-soft)] text-[16px] text-accent" aria-hidden="true">◌</div>
        <h2 className="text-[16px] font-semibold">{title}</h2>
        <p className="mt-1 text-[12.5px] leading-6 text-muted">{detail}</p>
        {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
      </div>
    </div>
  )
}

function SessionPane({
  hostId,
  session,
  repo,
  worktree,
  socketOrigin,
  runtimeReady,
  onNewSession,
  onAddProject,
  onNewWorktree,
  onSessionState,
  onSessionUpdated,
  onSessionRemoved,
}: {
  hostId: string | null
  session: Session | null
  repo: Repo | null
  worktree: Worktree | null
  socketOrigin: string | undefined
  runtimeReady: boolean
  onNewSession: () => void
  onAddProject: () => void
  onNewWorktree: () => void
  onSessionState: (sessionId: string, state: SessionState) => void
  onSessionUpdated: (session: Session) => void
  onSessionRemoved: (sessionId: string) => void
}) {
  const [action, setAction] = useState<'stop' | 'restart' | 'resume' | 'remove' | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    setConfirmRemove(false)
    setActionError(null)
  }, [session?.id])

  if (!session) {
    return (
      <main className="min-h-0 p-2">
        <div className="h-full overflow-hidden rounded-[14px] border border-line bg-panel" style={{ boxShadow: 'var(--ic-shadow-sheet)' }}>
          <EmptyState
            title={worktree ? 'No sessions in this worktree' : repo ? 'No worktree yet' : 'No project yet'}
            detail={
              worktree
                ? `Start an agent in ${worktree.branch} and its terminal will appear here.`
                : repo
                  ? 'Create an isolated worktree to start an agent.'
                  : 'Add a local Git checkout to start working.'
            }
            action={
              worktree ? (
                <Button type="primary" onClick={onNewSession}>Start session</Button>
              ) : repo ? (
                <Button type="primary" onClick={onNewWorktree}>New worktree</Button>
              ) : hostId ? (
                <Button type="primary" onClick={onAddProject}>Add project</Button>
              ) : undefined
            }
          />
        </div>
      </main>
    )
  }

  const badge = sessionBadge(session)
  const terminal = session.state === 'live' || session.state === 'starting'

  async function updateLifecycle(kind: 'stop' | 'restart' | 'resume'): Promise<void> {
    if (!hostId || !session || action !== null) return
    setAction(kind)
    setActionError(null)
    try {
      const result = kind === 'stop'
        ? await stopSession(hostId, session.id)
        : kind === 'restart'
          ? await restartSession(hostId, session.id)
          : await resumeSession(hostId, session.id)
      onSessionUpdated(result.session)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setAction(null)
    }
  }

  async function remove(): Promise<void> {
    if (!hostId || !session || action !== null) return
    setAction('remove')
    setActionError(null)
    try {
      if (terminal) await stopSession(hostId, session.id)
      await removeSession(hostId, session.id)
      setConfirmRemove(false)
      onSessionRemoved(session.id)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setAction(null)
    }
  }

  return (
    <>
      <main className="min-h-0 p-2">
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-[14px] border border-line bg-panel" style={{ boxShadow: 'var(--ic-shadow-sheet)' }}>
          <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4">
            <HarnessTile harness={session.harness} size={36} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{session.title}</h1>
                <Badge status={badge.status} text={badge.text} />
              </div>
              <div className="truncate text-[11.5px] text-muted">
                {repo ? `${repo.name} / ${worktree?.branch ?? ''}` : session.id}
              </div>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {terminal ? (
                <Button
                  size="small"
                  type="text"
                  onClick={() => void updateLifecycle('stop')}
                  loading={action === 'stop'}
                  disabled={action !== null}
                >
                  Stop
                </Button>
              ) : (
                <>
                  {session.resumeAvailable ? (
                    <Button
                      size="small"
                      type="text"
                      onClick={() => void updateLifecycle('resume')}
                      loading={action === 'resume'}
                      disabled={action !== null}
                    >
                      Resume
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    type="text"
                    onClick={() => void updateLifecycle('restart')}
                    loading={action === 'restart'}
                    disabled={action !== null}
                  >
                    Restart
                  </Button>
                </>
              )}
              <Button
                size="small"
                type="text"
                danger
                onClick={() => setConfirmRemove(true)}
                disabled={action !== null}
              >
                Remove
              </Button>
              <Button size="small" type="default" onClick={onNewSession} disabled={!hostId || !worktree || action !== null}>
                New session
              </Button>
            </div>
          </header>

          {actionError !== null ? (
            <div className="shrink-0 border-b border-line px-4 py-2">
              <Alert type="error" showIcon message={actionError} />
            </div>
          ) : null}

          {runtimeReady && hostId ? (
            <TerminalPane
              key={`${session.id}:${session.incarnationId ?? ''}`}
              hostId={hostId}
              sessionId={session.id}
              title={session.title}
              visible
              socketOrigin={socketOrigin}
              onSessionState={(state) => onSessionState(session.id, state)}
            />
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center text-[12px] text-muted">
              Preparing terminal…
            </div>
          )}
        </div>
      </main>

      <Dialog
        open={confirmRemove}
        title="Remove session?"
        description={session.title}
        onClose={() => {
          if (action !== 'remove') setConfirmRemove(false)
        }}
        footer={
          <>
            <Button type="text" onClick={() => setConfirmRemove(false)} disabled={action === 'remove'}>Cancel</Button>
            <Button type="primary" danger loading={action === 'remove'} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <p className="text-[11.5px] leading-5 text-muted">
          The terminal and its scrollback will be removed.
          {terminal ? ' The running agent will be stopped first.' : ''}
        </p>
      </Dialog>
    </>
  )
}

type ReviewEntry = GitStatusEntry & { scope: GitStatusArea }

function reviewError(error: unknown): string {
  if (error instanceof ApiError) return `${error.status} ${error.code}: ${error.message}`
  if (error instanceof Error) return error.message
  return String(error)
}

function collectEntries(status: GitStatus): ReviewEntry[] {
  return [
    ...status.conflicted.map((entry) => ({ ...entry, scope: 'conflicted' as const })),
    ...status.staged.map((entry) => ({ ...entry, scope: 'staged' as const })),
    ...status.unstaged.map((entry) => ({ ...entry, scope: 'unstaged' as const })),
    ...status.untracked.map((entry) => ({ ...entry, scope: 'untracked' as const })),
  ]
}

function toTarget(entry: ReviewEntry): GitPathTarget {
  return {
    path: entry.path,
    ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
    area: entry.area,
    status: entry.status,
  }
}

function batchMessage(result: GitBatchResult, verb: string): string {
  if (result.failed > 0) {
    return `${result.failed} file${result.failed === 1 ? '' : 's'} could not be ${verb}.`
  }
  if (result.applied === 0) return 'Nothing changed.'
  return `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${result.applied} file${result.applied === 1 ? '' : 's'}.`
}

function operationLabel(operation: GitOperationKind): string {
  if (operation === '') return 'Operation'
  return operation.charAt(0).toUpperCase() + operation.slice(1)
}

function ReviewPane({
  hostId,
  worktree,
  primaryWorktree,
  refreshKey,
  onSelectWorktree,
}: {
  hostId: string | null
  worktree: Worktree | null
  primaryWorktree: Worktree | null
  refreshKey: string
  onSelectWorktree: (id: string) => void
}) {
  const [tab, setTab] = useState<'changes' | 'files' | 'search' | 'history'>('changes')
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [selected, setSelected] = useState<ReviewEntry | null>(null)
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [loading, setLoading] = useState(false)
  const [diffLoading, setDiffLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [working, setWorking] = useState<'stage' | 'unstage' | 'discard' | 'commit' | 'fetch' | 'continue' | 'abort' | null>(null)
  const [message, setMessage] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [discardTargets, setDiscardTargets] = useState<GitPathTarget[] | null>(null)
  const [historyTick, setHistoryTick] = useState(0)
  const [fileRequest, setFileRequest] = useState<{ path: string; line: number; nonce: number } | null>(null)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [pushOpen, setPushOpen] = useState(false)
  const [pullOpen, setPullOpen] = useState(false)
  const [operation, setOperation] = useState<GitOperationKind>('')
  const [conflictPath, setConflictPath] = useState<string | null>(null)
  const [abortConfirm, setAbortConfirm] = useState(false)

  const entries = status ? collectEntries(status) : []
  const stageable = entries.filter((entry) => entry.area === 'unstaged' || entry.area === 'untracked')
  const staged = entries.filter((entry) => entry.area === 'staged')
  const discardable = stageable

  useEffect(() => {
    setStatus(null)
    setSelected(null)
    setDiff(null)
    setActionError(null)
    setNotice(null)
    setMessage('')
    setOperation('')
    setConflictPath(null)
    setAbortConfirm(false)
  }, [hostId, worktree?.id])

  useEffect(() => {
    if (!hostId || !worktree) {
      setStatus(null)
      setSelected(null)
      setDiff(null)
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    setError(null)
    gitStatus(hostId, worktree.id, true)
      .then((result) => {
        if (!alive) return
        setStatus(result)
        const nextEntries = collectEntries(result)
        setSelected((current) => {
          if (current) {
            const match = nextEntries.find((entry) => entry.path === current.path)
            if (match) return match
          }
          return nextEntries[0] ?? null
        })
      })
      .catch((cause) => {
        if (alive) setError(reviewError(cause))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    gitOperationState(hostId, worktree.id)
      .then((result) => {
        if (alive) setOperation(result)
      })
      .catch(() => {
        if (alive) setOperation('')
      })
    return () => {
      alive = false
    }
  }, [hostId, worktree?.id, refreshTick, refreshKey])

  useEffect(() => {
    if (!hostId || !worktree || !selected) {
      setDiff(null)
      return
    }
    let alive = true
    setDiff(null)
    setDiffLoading(true)
    const scope = selected.scope === 'conflicted' ? 'conflict' : selected.scope
    gitDiff(hostId, worktree.id, selected.path, scope)
      .then((result) => {
        if (alive) setDiff(result)
      })
      .catch((cause) => {
        if (alive) setError(reviewError(cause))
      })
      .finally(() => {
        if (alive) setDiffLoading(false)
      })
    return () => {
      alive = false
    }
  }, [hostId, worktree?.id, selected?.path, selected?.scope])

  useEffect(() => {
    const onFocus = () => setRefreshTick((value) => value + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  async function runBatch(kind: 'stage' | 'unstage', targets: GitPathTarget[]): Promise<void> {
    if (!hostId || !worktree || targets.length === 0 || working !== null) return
    setWorking(kind)
    setActionError(null)
    setNotice(null)
    try {
      const result = kind === 'stage'
        ? await stagePaths(hostId, worktree.id, targets)
        : await unstagePaths(hostId, worktree.id, targets)
      const text = batchMessage(result, kind === 'stage' ? 'staged' : 'unstaged')
      if (result.failed > 0) setActionError(text)
      else setNotice(text)
      setRefreshTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  async function confirmDiscard(): Promise<void> {
    if (!hostId || !worktree || !discardTargets || working !== null) return
    const targets = discardTargets
    setDiscardTargets(null)
    setWorking('discard')
    setActionError(null)
    setNotice(null)
    try {
      const result = await discardPaths(hostId, worktree.id, targets, status?.revision)
      const text = batchMessage(result, 'discarded')
      if (result.failed > 0) setActionError(text)
      else {
        setNotice(text)
        setSelected(null)
        setDiff(null)
      }
      setRefreshTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  async function fetchUpdates(): Promise<void> {
    if (!hostId || !worktree || working !== null) return
    setWorking('fetch')
    setActionError(null)
    setNotice(null)
    try {
      await fetchRemote(hostId, worktree.id)
      setNotice('Fetched remote updates.')
      setRefreshTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  async function continueOperation(): Promise<void> {
    if (!hostId || !worktree || working !== null) return
    setWorking('continue')
    setActionError(null)
    setNotice(null)
    try {
      const result = await continueGitOperation(hostId, worktree.id)
      if (result.conflict) {
        setActionError('Conflicts remain. Resolve every conflicted file, then continue again.')
      } else {
        setOperation('')
        setNotice(`${operationLabel(operation)} continued.`)
        setHistoryTick((value) => value + 1)
      }
      setRefreshTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  async function abortOperation(): Promise<void> {
    if (!hostId || !worktree || working !== null) return
    setAbortConfirm(false)
    setWorking('abort')
    setActionError(null)
    setNotice(null)
    try {
      await abortGitOperation(hostId, worktree.id)
      setOperation('')
      setNotice(`${operationLabel(operation)} aborted.`)
      setRefreshTick((value) => value + 1)
      setHistoryTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  async function commit(): Promise<void> {
    const trimmed = message.trim()
    if (!hostId || !worktree || trimmed.length === 0 || staged.length === 0 || working !== null) return
    setWorking('commit')
    setActionError(null)
    setNotice(null)
    try {
      const result = await commitChanges(hostId, worktree.id, trimmed)
      setMessage('')
      setSelected(null)
      setDiff(null)
      setNotice(`Committed ${result.shortOid} · ${result.files} file${result.files === 1 ? '' : 's'}.`)
      setRefreshTick((value) => value + 1)
      setHistoryTick((value) => value + 1)
    } catch (cause) {
      setActionError(reviewError(cause))
    } finally {
      setWorking(null)
    }
  }

  const rowAction = 'grid h-6 w-6 shrink-0 place-items-center rounded text-[12px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:pointer-events-none disabled:opacity-40'
  const toolbarAction = 'rounded px-1.5 py-0.5 text-[10.5px] text-muted transition-colors hover:bg-panel hover:text-ink disabled:pointer-events-none disabled:opacity-40'

  return (
    <aside className="min-h-0 border-l border-line bg-panel p-2">
      <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-[14px] border border-line bg-panel-raised" style={{ boxShadow: 'var(--ic-shadow-sheet)' }}>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          <span className="text-[13px] font-medium">Review</span>
          <span className="text-[11px] text-faint">
            · {loading && !status ? 'loading' : `${entries.length} files`}
            {staged.length > 0 ? ` · ${staged.length} staged` : ''}
          </span>
          {tab === 'changes' ? (
            <button
              type="button"
              onClick={() => setRefreshTick((value) => value + 1)}
              disabled={!worktree || loading}
              className="grid h-6 w-6 place-items-center rounded text-[12px] text-muted transition-colors hover:bg-panel hover:text-ink disabled:pointer-events-none disabled:opacity-40"
              aria-label="Refresh git status"
              title="Refresh git status"
            >
              ↻
            </button>
          ) : null}
          <span className="ml-auto max-w-[100px] truncate text-[10.5px] text-faint">{worktree?.branch ?? ''}</span>
        </header>

        <div className="flex shrink-0 gap-1 border-b border-line px-2 py-1.5">
          {(['changes', 'files', 'search', 'history'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`rounded-[5px] px-2 py-1 text-[11.5px] capitalize ${
                tab === value ? 'bg-panel text-ink' : 'text-muted hover:text-ink'
              }`}
              aria-pressed={tab === value}
            >
              {value}
            </button>
          ))}
        </div>

        {tab === 'changes' && operation !== '' ? (
          <div className="flex h-7 shrink-0 items-center gap-2 border-b border-warning/40 bg-warning/10 px-2 text-[10.5px] text-warning">
            <span className="min-w-0 truncate">
              {operationLabel(operation)} in progress · {entries.filter((entry) => entry.area === 'conflicted').length} unresolved
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => void continueOperation()}
                disabled={working !== null}
                className="rounded px-1.5 py-0.5 text-[10.5px] text-warning hover:bg-warning/10 disabled:pointer-events-none disabled:opacity-40"
              >
                {working === 'continue' ? 'Continuing…' : 'Continue'}
              </button>
              <button
                type="button"
                onClick={() => setAbortConfirm(true)}
                disabled={working !== null}
                className="rounded px-1.5 py-0.5 text-[10.5px] text-danger hover:bg-danger/10 disabled:pointer-events-none disabled:opacity-40"
              >
                Abort
              </button>
            </div>
          </div>
        ) : null}

        {tab === 'changes' && worktree ? (
          <div className="flex h-7 shrink-0 items-center gap-2 border-b border-line px-2 text-[10px] text-muted">
            <span className="min-w-0 truncate font-mono text-ink">{worktree.branch}</span>
            {status?.upstream ? (
              <span className="shrink-0 text-faint">{status.ahead}↑ {status.behind}↓</span>
            ) : (
              <span className="shrink-0 text-faint">{status === null ? '…' : 'no upstream'}</span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => void fetchUpdates()}
                disabled={working !== null || loading || status === null}
                className={toolbarAction}
              >
                {working === 'fetch' ? 'Fetching…' : 'Fetch'}
              </button>
              {status?.upstream && status.behind > 0 ? (
                <button
                  type="button"
                  onClick={() => setPullOpen(true)}
                  disabled={working !== null || loading || operation !== ''}
                  className={toolbarAction}
                >
                  Pull
                </button>
              ) : null}
              {worktree.kind !== 'primary' && primaryWorktree && primaryWorktree.id !== worktree.id ? (
                <button
                  type="button"
                  onClick={() => setMergeOpen(true)}
                  disabled={working !== null || loading || status === null || operation !== ''}
                  className={toolbarAction}
                >
                  Merge…
                </button>
              ) : null}
              {status === null || !status.upstream || status.ahead > 0 ? (
                <button
                  type="button"
                  onClick={() => setPushOpen(true)}
                  disabled={working !== null || loading || status === null || operation !== ''}
                  className={toolbarAction}
                >
                  Push
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {tab === 'changes' ? (
          <div className="flex shrink-0 items-center gap-0.5 border-b border-line px-2 py-1">
            <button
              type="button"
              onClick={() => void runBatch('stage', stageable.map(toTarget))}
              disabled={working !== null || stageable.length === 0}
              className={toolbarAction}
            >
              Stage all
            </button>
            <button
              type="button"
              onClick={() => void runBatch('unstage', staged.map(toTarget))}
              disabled={working !== null || staged.length === 0}
              className={toolbarAction}
            >
              Unstage all
            </button>
            <button
              type="button"
              onClick={() => setDiscardTargets(discardable.map(toTarget))}
              disabled={working !== null || discardable.length === 0}
              className={`${toolbarAction} text-danger hover:text-danger`}
            >
              Discard…
            </button>
          </div>
        ) : null}

        {tab === 'changes' && (actionError !== null || error !== null) ? (
          <div className="border-b border-[var(--ic-red)] bg-[var(--ic-red-soft)] px-3 py-2 text-[11px] text-[var(--ic-red)]">
            {actionError ?? error}
          </div>
        ) : null}
        {tab === 'changes' && notice !== null ? (
          <div className="border-b border-line bg-panel px-3 py-2 text-[11px] text-muted">{notice}</div>
        ) : null}

        {tab === 'changes' ? (
          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,40%)_minmax(0,60%)]">
            <div className="min-h-0 overflow-auto border-b border-line p-1.5">
              {!worktree ? (
                <p className="px-2 py-1 text-[11.5px] text-muted">No worktree selected.</p>
              ) : status === null ? (
                <p className="px-2 py-1 text-[11.5px] text-muted">
                  {loading ? 'Reading git status…' : 'Git status unavailable.'}
                </p>
              ) : entries.length === 0 ? (
                <p className="px-2 py-1 text-[11.5px] text-muted">Working tree is clean.</p>
              ) : (
                entries.map((entry) => {
                  const active = entry.path === selected?.path && entry.area === selected?.area
                  return (
                    <div
                      key={`${entry.scope}:${entry.path}`}
                      className={`group flex items-center gap-0.5 rounded-md ${active ? 'bg-panel' : 'hover:bg-panel'}`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelected(entry)}
                        aria-current={active ? 'true' : undefined}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[11px]"
                      >
                        <span className="w-3 shrink-0 text-center font-mono text-[10px] text-faint">{entry.code.trim() || '·'}</span>
                        <span className="min-w-0 flex-1 truncate">{entry.path}</span>
                        {entry.additions !== undefined || entry.deletions !== undefined ? (
                          <span className="shrink-0 font-mono text-[9.5px]">
                            <span className="text-accent">+{entry.additions ?? 0}</span>{' '}
                            <span className="text-[var(--ic-red)]">−{entry.deletions ?? 0}</span>
                          </span>
                        ) : null}
                      </button>
                      {entry.area === 'staged' ? (
                        <button
                          type="button"
                          onClick={() => void runBatch('unstage', [toTarget(entry)])}
                          disabled={working !== null}
                          className={rowAction}
                          aria-label={`Unstage ${entry.path}`}
                          title="Unstage"
                        >
                          −
                        </button>
                      ) : entry.area === 'conflicted' ? (
                        <button
                          type="button"
                          onClick={() => setConflictPath(entry.path)}
                          disabled={working !== null}
                          className={`${rowAction} text-warning hover:text-warning`}
                          aria-label={`Resolve conflict in ${entry.path}`}
                          title="Resolve conflict"
                        >
                          ✓
                        </button>
                      ) : entry.area === 'unstaged' || entry.area === 'untracked' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void runBatch('stage', [toTarget(entry)])}
                            disabled={working !== null}
                            className={rowAction}
                            aria-label={`Stage ${entry.path}`}
                            title="Stage"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => setDiscardTargets([toTarget(entry)])}
                            disabled={working !== null}
                            className={`${rowAction} hover:text-danger`}
                            aria-label={`Discard changes in ${entry.path}`}
                            title="Discard changes"
                          >
                            ↺
                          </button>
                        </>
                      ) : null}
                    </div>
                  )
                })
              )}
            </div>

            <div className="min-h-0 overflow-hidden">
              {diffLoading ? (
                <p className="p-3 text-[11.5px] text-faint">Loading diff…</p>
              ) : (
                <DiffLines diff={diff} />
              )}
            </div>
          </div>
        ) : tab === 'files' ? (
          <FilesPane
            hostId={hostId}
            worktree={worktree}
            refreshKey={refreshKey}
            openRequest={fileRequest}
            onOpenHandled={() => setFileRequest(null)}
            onFileSaved={() => setRefreshTick((value) => value + 1)}
          />
        ) : tab === 'search' ? (
          <SearchPane
            hostId={hostId}
            worktree={worktree}
            onOpenFile={(path, line) => {
              setFileRequest({ path, line, nonce: Date.now() })
              setTab('files')
            }}
          />
        ) : (
          <HistoryPane
            hostId={hostId}
            worktree={worktree}
            commitTick={historyTick}
          />
        )}

        {tab === 'changes' ? (
          <footer className="flex shrink-0 items-center gap-2 border-t border-line p-2">
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void commit()
                }
              }}
              disabled={working !== null}
              className="h-8 min-w-0 flex-1 rounded-md border border-line bg-panel px-2 text-[11.5px] text-ink placeholder:text-faint disabled:opacity-55"
              placeholder={staged.length > 0 ? `${staged.length} staged · commit message` : 'Stage files to commit'}
              aria-label="Commit message"
            />
            <Button
              type="primary"
              size="small"
              loading={working === 'commit'}
              disabled={working !== null || stageable.length + staged.length === 0 || message.trim().length === 0 || staged.length === 0}
              onClick={() => void commit()}
            >
              Commit
            </Button>
          </footer>
        ) : null}
      </div>

      <ResolveConflictDialog
        open={conflictPath !== null}
        hostId={hostId}
        worktreeId={worktree?.id ?? null}
        path={conflictPath}
        onClose={() => setConflictPath(null)}
        onOpenFile={(path) => {
          setFileRequest({ path, line: 1, nonce: Date.now() })
          setTab('files')
        }}
        onResolved={() => {
          setNotice('Conflict marked resolved.')
          setRefreshTick((value) => value + 1)
        }}
      />
      <Dialog
        open={abortConfirm}
        title={`Abort ${operationLabel(operation)}?`}
        description={worktree?.branch ?? ''}
        onClose={() => setAbortConfirm(false)}
        footer={
          <>
            <Button type="text" onClick={() => setAbortConfirm(false)} disabled={working === 'abort'}>Cancel</Button>
            <Button type="primary" danger loading={working === 'abort'} onClick={() => void abortOperation()}>
              Abort
            </Button>
          </>
        }
      >
        <p className="text-[11.5px] leading-5 text-muted">
          The in-progress operation is discarded. Review the worktree afterward; files may
          need restoring or re-merging.
        </p>
      </Dialog>
      <MergeWorktreeDialog
        open={mergeOpen}
        hostId={hostId}
        source={worktree}
        target={primaryWorktree}
        onClose={() => setMergeOpen(false)}
        onMerged={(result) => {
          if (result.conflict) {
            setActionError(`Merge produced conflicts in ${primaryWorktree?.branch ?? 'the target worktree'}. Resolve them there.`)
            if (primaryWorktree) onSelectWorktree(primaryWorktree.id)
          } else {
            setNotice(`Merged ${worktree?.branch ?? ''} into ${primaryWorktree?.branch ?? ''}.`)
          }
          setRefreshTick((value) => value + 1)
        }}
      />
      <PullBranchDialog
        open={pullOpen}
        hostId={hostId}
        worktree={worktree}
        upstream={status?.upstream}
        onClose={() => setPullOpen(false)}
        onPulled={(result) => {
          setNotice(result.upstream ? `Pulled ${result.upstream}.` : `Pulled ${worktree?.branch ?? ''}.`)
          setRefreshTick((value) => value + 1)
          setHistoryTick((value) => value + 1)
        }}
      />
      <PushBranchDialog
        open={pushOpen}
        hostId={hostId}
        worktree={worktree}
        upstream={status?.upstream}
        onClose={() => setPushOpen(false)}
        onPushed={(result) => {
          const branch = result.branch ?? worktree?.branch ?? ''
          setNotice(result.upstream ? `Pushed ${branch} to ${result.upstream}.` : `Pushed ${branch}.`)
          setRefreshTick((value) => value + 1)
        }}
      />

      <Dialog
        open={discardTargets !== null}
        title="Discard changes?"
        description={
          discardTargets
            ? `${discardTargets.length} file${discardTargets.length === 1 ? '' : 's'} will be restored from HEAD.`
            : ''
        }
        onClose={() => {
          if (working !== 'discard') setDiscardTargets(null)
        }}
        footer={
          <>
            <Button type="text" onClick={() => setDiscardTargets(null)} disabled={working === 'discard'}>Cancel</Button>
            <Button
              type="primary"
              danger
              loading={working === 'discard'}
              onClick={() => void confirmDiscard()}
            >
              Discard
            </Button>
          </>
        }
      >
        <p className="text-[11.5px] leading-5 text-muted">
          Untracked files are deleted. This cannot be undone.
        </p>
        {discardTargets ? (
          <ul className="mt-2 max-h-40 space-y-1 overflow-auto font-mono text-[10.5px] text-muted">
            {discardTargets.slice(0, 8).map((target) => (
              <li key={`${target.area}:${target.path}`} className="truncate">{target.path}</li>
            ))}
            {discardTargets.length > 8 ? <li>+{discardTargets.length - 8} more</li> : null}
          </ul>
        ) : null}
      </Dialog>
    </aside>
  )
}

export function RealWorkbench() {
  const runtime = useRuntimeInfo()
  const data = useDesktopData(runtime?.apiOrigin ?? undefined, runtime !== null)
  const [newSessionOpen, setNewSessionOpen] = useState(false)
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const [worktreeRepo, setWorktreeRepo] = useState<Repo | null>(null)
  const [worktreeToRemove, setWorktreeToRemove] = useState<Worktree | null>(null)
  const [repoToRemove, setRepoToRemove] = useState<Repo | null>(null)
  const [removalNotice, setRemovalNotice] = useState<string | null>(null)
  const [providersOpen, setProvidersOpen] = useState(false)
  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas text-ink">
      <TitleBar
        action={
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setProvidersOpen(true)}
              className="rounded-md px-2 py-1 text-[10.5px] text-faint hover:bg-panel-raised hover:text-muted"
            >
              Providers
            </button>
            <a
              href="?preview=1"
              className="rounded-md px-2 py-1 text-[10.5px] text-faint hover:bg-panel-raised hover:text-muted"
            >
              Design preview
            </a>
          </div>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)_320px] overflow-hidden">
        <Rail
          host={data.host}
          repo={data.repo}
          worktree={data.worktree}
          hosts={data.hosts}
          repos={data.repos}
          worktrees={data.worktrees}
          sessions={data.sessions}
          activeSession={data.activeSession}
          loading={data.loading}
          onAddProject={() => setAddProjectOpen(true)}
          onNewWorktree={setWorktreeRepo}
          onRemoveRepo={setRepoToRemove}
          onRemoveWorktree={setWorktreeToRemove}
          selectSession={data.selectSession}
          selectRepo={data.selectRepo}
          selectWorktree={data.selectWorktree}
        />
        <SessionPane
          hostId={data.host?.id ?? null}
          session={data.activeSession}
          repo={data.repo}
          worktree={data.worktree}
          socketOrigin={runtime?.apiOrigin ?? undefined}
          runtimeReady={runtime !== null}
          onNewSession={() => setNewSessionOpen(true)}
          onAddProject={() => setAddProjectOpen(true)}
          onNewWorktree={() => setWorktreeRepo(data.repo)}
          onSessionState={data.updateSessionState}
          onSessionUpdated={data.replaceSession}
          onSessionRemoved={data.removeSessionLocal}
        />
        <ReviewPane
          hostId={data.host?.id ?? null}
          worktree={data.worktree}
          primaryWorktree={data.worktrees.find((entry) => entry.kind === 'primary') ?? null}
          refreshKey={`${data.activeSession?.id ?? ''}:${data.activeSession?.state ?? ''}:${data.activeSession?.activity?.state ?? ''}:${data.activeSession?.activity?.since ?? ''}`}
          onSelectWorktree={data.selectWorktree}
        />
      </div>
      <AddProjectDialog
        open={addProjectOpen}
        host={data.host}
        onClose={() => setAddProjectOpen(false)}
        onAdded={data.addRepo}
      />
      <NewWorktreeDialog
        open={worktreeRepo !== null}
        host={data.host}
        repo={worktreeRepo}
        onClose={() => setWorktreeRepo(null)}
        onCreated={data.addWorktree}
      />
      <RemoveWorktreeDialog
        open={worktreeToRemove !== null}
        host={data.host}
        repo={data.repo}
        worktree={worktreeToRemove}
        onClose={() => setWorktreeToRemove(null)}
        onRemoved={(branchDeleteError) => {
          if (worktreeToRemove) data.removeWorktreeLocal(worktreeToRemove.id)
          if (branchDeleteError) {
            setRemovalNotice(`Worktree removed, but its branch was not deleted: ${branchDeleteError}`)
          }
        }}
      />
      <RemoveRepoDialog
        open={repoToRemove !== null}
        host={data.host}
        repo={repoToRemove}
        onClose={() => setRepoToRemove(null)}
        onRemoved={() => {
          if (repoToRemove) data.removeRepoLocal(repoToRemove.id)
        }}
      />
      <ProvidersDialog
        open={providersOpen}
        hostId={data.host?.id ?? null}
        onClose={() => setProvidersOpen(false)}
      />
      <NewSessionDialog
        open={newSessionOpen}
        host={data.host}
        worktree={data.worktree}
        onClose={() => setNewSessionOpen(false)}
        onCreated={data.addSession}
      />
      {removalNotice !== null ? (
        <div className="fixed bottom-16 left-1/2 z-50 flex max-w-[560px] -translate-x-1/2 items-start gap-3 rounded-[10px] border border-warning/50 bg-[var(--ic-orange-soft)] px-4 py-3 text-[12px] text-warning shadow-lg">
          <span className="min-w-0 flex-1">{removalNotice}</span>
          <button type="button" className="shrink-0 underline" onClick={() => setRemovalNotice(null)}>dismiss</button>
        </div>
      ) : null}
      {data.error ? (
        <div className="fixed bottom-3 left-1/2 z-50 max-w-[560px] -translate-x-1/2 rounded-[10px] border border-[var(--ic-red)] bg-[var(--ic-red-soft)] px-4 py-3 text-[12px] text-[var(--ic-red)] shadow-lg">
          {data.error}{' '}
          <button type="button" className="underline" onClick={data.refresh}>retry</button>
        </div>
      ) : null}
    </div>
  )
}
