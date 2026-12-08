import { useState } from 'react'
import {
  commitChanges,
  resolveConflict,
  stagePaths,
  unstagePaths,
} from '@shared/client/api/scm'
import { Alert, Button } from '../components/ui'
import { SearchIcon } from '../components/workbench/icons'
import { worktreePrimaryLabel } from '../components/workbench/tree-model'
import { useT } from '../i18n'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { GitStatusEntry } from '@shared/client/types/git'
import type { GitBatchResult, GitPathTarget } from '@shared/client/types/scm'
import { MobileFileBrowser } from './MobileFileBrowser'
import { MobileSheet } from './MobileSheet'
import { useWorktreeReview } from './use-worktree-review'
import type { DiffTarget, FileTarget } from './navigation'
import {
  changeGroups,
  commitAge,
  pathParts,
  statusLetter,
  statusTone,
  totalChangeCount,
  uniqueChangedFiles,
  type ChangeTone,
  type ReviewTab,
} from './review-model'

interface MobileWorktreeSheetProps {
  host: Host
  session: Session
  open: boolean
  tab: ReviewTab | null
  onTabChange: (tab: ReviewTab) => void
  onClose: () => void
  onOpenFile: (target: FileTarget) => void
  onOpenDiff: (target: DiffTarget) => void
}

const TONE_TEXT: Record<ChangeTone, string> = {
  success: 'text-success',
  danger: 'text-danger',
  warning: 'text-warning',
  accent: 'text-accent',
  muted: 'text-muted',
}

function ChangeStats({ entry }: { entry: GitStatusEntry }) {
  if (entry.binary === true) {
    return <span className="shrink-0 font-mono text-[9px] text-muted">bin</span>
  }
  if ((entry.additions ?? 0) === 0 && (entry.deletions ?? 0) === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px] tabular-nums">
      {(entry.additions ?? 0) > 0 ? <span className="text-success">+{entry.additions}</span> : null}
      {(entry.deletions ?? 0) > 0 ? <span className="text-danger">−{entry.deletions}</span> : null}
    </span>
  )
}

export function MobileWorktreeSheet({
  host,
  session,
  open,
  tab,
  onTabChange,
  onClose,
  onOpenFile,
  onOpenDiff,
}: MobileWorktreeSheetProps) {
  const t = useT()
  const review = useWorktreeReview(host.id, session.worktreeId, open)
  const [filter, setFilter] = useState('')
  const [fileMode, setFileMode] = useState<'changed' | 'browse'>('changed')
  const [browsePath, setBrowsePath] = useState('')
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [commitAll, setCommitAll] = useState(true)
  const [commitBusy, setCommitBusy] = useState(false)
  const [scmError, setScmError] = useState<string | null>(null)
  const [scmNotice, setScmNotice] = useState<string | null>(null)
  const activeTab: ReviewTab = tab ?? 'files'
  const total = totalChangeCount(review.status)
  const changedFiles = uniqueChangedFiles(review.status)
  const fileCount = changedFiles.length
  const title = review.worktree !== null
    ? worktreePrimaryLabel(review.worktree)
    : review.status?.branch !== undefined && review.status.branch !== ''
      ? review.status.branch
      : t('Worktree')

  const statusBits: string[] = []
  if (review.status !== null) {
    statusBits.push(fileCount === 0 ? t('Working tree clean') : t('{n} changed files', { n: fileCount }))
    if (review.status.ahead > 0) statusBits.push(`↑${review.status.ahead}`)
    if (review.status.behind > 0) statusBits.push(`↓${review.status.behind}`)
  } else if (review.loading) {
    statusBits.push(t('Loading…'))
  }
  const subtitle = statusBits.join(' · ')

  const files = changedFiles.filter((entry) =>
    filter.trim() === '' || entry.path.toLowerCase().includes(filter.trim().toLowerCase()))

  const changeByPath = new Map(changedFiles.map((entry) => [entry.path, entry]))
  const changeDirs = new Set<string>()
  for (const entry of review.status === null
    ? []
    : [
        ...review.status.conflicted,
        ...review.status.staged,
        ...review.status.unstaged,
        ...review.status.untracked,
      ]) {
    const parts = entry.path.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      changeDirs.add(parts.slice(0, index).join('/'))
    }
  }

  function targetFor(entry: GitStatusEntry, returnTab: ReviewTab): DiffTarget {
    return {
      hostId: host.id,
      sessionId: session.id,
      worktreeId: session.worktreeId,
      path: entry.path,
      ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
      scope: entry.area,
      status: entry.status,
      ...(entry.area === 'conflicted' ? { conflicted: true } : {}),
      ...(review.status?.revision !== undefined ? { revision: review.status.revision } : {}),
      returnTab,
    }
  }

  function openFile(entry: GitStatusEntry): void {
    const target = targetFor(entry, 'files')
    if (entry.status === 'deleted' || entry.binary === true) {
      onOpenDiff(target)
      return
    }
    onOpenFile(target)
  }

  function openBrowseFile(path: string): void {
    const entry = changeByPath.get(path)
    if (entry !== undefined) {
      openFile(entry)
      return
    }
    onOpenFile({
      hostId: host.id,
      sessionId: session.id,
      worktreeId: session.worktreeId,
      path,
      returnTab: 'files',
    })
  }

  function gitTargetFor(entry: GitStatusEntry): GitPathTarget {
    return {
      path: entry.path,
      ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
      area: entry.area,
      status: entry.status,
      ...(entry.area === 'conflicted' ? { conflicted: true } : {}),
    }
  }

  function batchFailure(result: GitBatchResult): string {
    return result.outcomes
      .filter((outcome) => outcome.outcome === 'failed')
      .map((outcome) => `${outcome.path}: ${outcome.reason ?? 'failed'}`)
      .join(' · ')
  }

  async function runBatch(action: 'stage' | 'unstage', entries: GitStatusEntry[]): Promise<void> {
    if (busyPath !== null || entries.length === 0) return
    const key = entries.length === 1 ? (entries[0]?.path ?? action) : action
    const targets = entries.map(gitTargetFor)
    setBusyPath(key)
    setScmError(null)
    setScmNotice(null)
    try {
      const result = action === 'stage'
        ? await stagePaths(host.id, session.worktreeId, targets)
        : await unstagePaths(host.id, session.worktreeId, targets)
      if (result.failed > 0) {
        setScmError(batchFailure(result))
      } else if (result.applied > 0) {
        setScmNotice(action === 'stage'
          ? t('Staged {n}.', { n: result.applied })
          : t('Unstaged {n}.', { n: result.applied }))
      }
      review.refresh()
    } catch (cause) {
      setScmError(cause instanceof Error ? cause.message : t('The Git operation failed.'))
    } finally {
      setBusyPath(null)
    }
  }

  async function resolveEntry(entry: GitStatusEntry): Promise<void> {
    if (busyPath !== null) return
    setBusyPath(entry.path)
    setScmError(null)
    setScmNotice(null)
    try {
      await resolveConflict(host.id, session.worktreeId, entry.path)
      setScmNotice(t('Resolved {path}.', { path: entry.path }))
      review.refresh()
    } catch (cause) {
      setScmError(cause instanceof Error ? cause.message : t('Unable to mark the conflict resolved.'))
    } finally {
      setBusyPath(null)
    }
  }

  const stagedCount = review.status?.staged.length ?? 0
  const conflictedCount = review.status?.conflicted.length ?? 0
  const candidateTargets = review.status === null
    ? []
    : [...review.status.unstaged, ...review.status.untracked]
  const canCommit = review.status !== null
    && message.trim() !== ''
    && !commitBusy
    && conflictedCount === 0
    && (stagedCount > 0 || (commitAll && candidateTargets.length > 0))

  async function commit(): Promise<void> {
    if (!canCommit || review.status === null) return
    setCommitBusy(true)
    setScmError(null)
    setScmNotice(null)
    try {
      if (commitAll && candidateTargets.length > 0) {
        const staged = await stagePaths(
          host.id,
          session.worktreeId,
          candidateTargets.map(gitTargetFor),
        )
        if (staged.failed > 0) {
          setScmError(batchFailure(staged))
          review.refresh()
          return
        }
      }
      const result = await commitChanges(host.id, session.worktreeId, message.trim())
      setScmNotice(t('Committed {oid} {subject}', {
        oid: result.shortOid,
        subject: result.subject,
      }))
      setMessage('')
      review.refresh()
    } catch (cause) {
      setScmError(cause instanceof Error ? cause.message : t('Unable to commit.'))
    } finally {
      setCommitBusy(false)
    }
  }

  const loadingBlock = (
    <div className="space-y-2 px-3 py-3" aria-label={t('Loading…')}>
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="h-9 animate-pulse rounded-lg bg-panel-raised/60 motion-reduce:animate-none" />
      ))}
    </div>
  )

  return (
    <MobileSheet
      open={open}
      title={title}
      subtitle={subtitle}
      tabs={[
        { key: 'files', label: t('Files') },
        { key: 'changes', label: t('Changes') },
        { key: 'history', label: t('History') },
      ]}
      activeTab={activeTab}
      onTabChange={(key) => onTabChange(key as ReviewTab)}
      onClose={onClose}
      onRefresh={review.refresh}
      refreshing={review.refreshing}
      footer={activeTab === 'changes' ? (
        <div className="px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2">
          {scmError !== null ? (
            <p className="mb-1.5 text-[10.5px] leading-snug text-danger">{scmError}</p>
          ) : scmNotice !== null ? (
            <p className="mb-1.5 text-[10.5px] leading-snug text-success">{scmNotice}</p>
          ) : null}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commit()
                }
              }}
              placeholder={t('Commit message')}
              aria-label={t('Commit message')}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="h-11 min-w-0 flex-1 rounded-full border border-line bg-canvas px-4 text-[16px] text-ink outline-none placeholder:text-muted/70 focus:border-accent/55"
            />
            <button
              type="button"
              disabled={!canCommit}
              onClick={() => void commit()}
              className="h-11 shrink-0 rounded-full bg-accent px-4 text-[12px] font-semibold text-accent-ink transition-transform active:scale-95 disabled:opacity-35"
            >
              {commitBusy ? t('Committing…') : t('Commit')}
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[10.5px] text-muted">
              <input
                type="checkbox"
                checked={commitAll}
                onChange={(event) => setCommitAll(event.target.checked)}
                className="h-4 w-4 accent-accent"
              />
              {t('Commit all')}
            </label>
            {conflictedCount > 0 ? (
              <span className="text-[10px] text-warning">{t('Resolve conflicts first')}</span>
            ) : null}
          </div>
        </div>
      ) : undefined}
    >
      {activeTab === 'files' ? (
        <div className="pb-6">
          <div className="flex gap-1 px-3 pt-2.5">
            <div className="flex flex-1 gap-1 rounded-lg bg-canvas p-0.5">
              <button
                type="button"
                aria-pressed={fileMode === 'changed'}
                onClick={() => setFileMode('changed')}
                className={`h-8 flex-1 rounded-md text-[11px] font-medium transition-colors ${
                  fileMode === 'changed'
                    ? 'bg-panel-raised text-ink shadow-[0_1px_2px_rgba(0,0,0,0.2)]'
                    : 'text-muted'
                }`}
              >
                {t('Changed')}
                <span className="ml-1 font-mono text-[9.5px] text-muted">{fileCount}</span>
              </button>
              <button
                type="button"
                aria-pressed={fileMode === 'browse'}
                onClick={() => setFileMode('browse')}
                className={`h-8 flex-1 rounded-md text-[11px] font-medium transition-colors ${
                  fileMode === 'browse'
                    ? 'bg-panel-raised text-ink shadow-[0_1px_2px_rgba(0,0,0,0.2)]'
                    : 'text-muted'
                }`}
              >
                {t('All files')}
              </button>
            </div>
          </div>

          <div className="px-3 py-2.5">
            <div className="flex h-10 items-center gap-2 rounded-lg border border-line bg-canvas px-3">
              <SearchIcon className="h-4 w-4 shrink-0 text-muted" />
              <input
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={fileMode === 'changed' ? t('Find a changed file') : t('Filter this folder')}
                aria-label={fileMode === 'changed' ? t('Find a changed file') : t('Filter this folder')}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-muted/70"
              />
            </div>
          </div>

          {fileMode === 'changed' ? (
            <>
              {review.statusError !== null ? (
                <div className="px-3 pb-2">
                  <Alert
                    type="error"
                    showIcon
                    message={review.statusError}
                    action={(
                      <Button size="small" type="text" onClick={review.refresh}>
                        {t('Retry')}
                      </Button>
                    )}
                  />
                </div>
              ) : null}

              {review.loading && review.status === null ? loadingBlock : null}

              {!review.loading && review.status !== null && total === 0 ? (
                <div className="px-6 py-10 text-center">
                  <p className="text-[13px] font-medium text-ink">{t('Working tree clean')}</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    {t('There are no staged, unstaged, or untracked changes.')}
                  </p>
                </div>
              ) : null}

              {files.length > 0 ? (
                <div>
                  {files.map((entry) => {
                    const parts = pathParts(entry.path)
                    return (
                      <button
                        key={`${entry.area}:${entry.path}`}
                        type="button"
                        onClick={() => openFile(entry)}
                        className="flex min-h-[52px] w-full items-center gap-3 border-t border-line px-4 py-2 text-left first:border-t-0 active:bg-panel-raised"
                      >
                        <span className={`w-3 shrink-0 text-center font-mono text-[11px] ${TONE_TEXT[statusTone(entry)]}`}>
                          {statusLetter(entry)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] text-ink">{parts.name}</span>
                          {parts.directory !== '' ? (
                            <span className="block truncate font-mono text-[10.5px] text-muted">{parts.directory}</span>
                          ) : null}
                        </span>
                        <ChangeStats entry={entry} />
                        <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">›</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}

              {review.status !== null && total > 0 && files.length === 0 ? (
                <p className="px-6 py-8 text-center text-[11.5px] text-muted">{t('No matching files.')}</p>
              ) : null}
            </>
          ) : (
            <MobileFileBrowser
              hostId={host.id}
              worktreeId={session.worktreeId}
              rootLabel={t('Worktree root')}
              filter={filter}
              path={browsePath}
              onPathChange={setBrowsePath}
              changes={changeByPath}
              changeDirs={changeDirs}
              onOpenFile={openBrowseFile}
            />
          )}
        </div>
      ) : activeTab === 'changes' ? (
        <div className="pb-6">
          {review.statusError !== null ? (
            <div className="px-3 py-2.5">
              <Alert
                type="error"
                showIcon
                message={review.statusError}
                action={(
                  <Button size="small" type="text" onClick={review.refresh}>
                    {t('Retry')}
                  </Button>
                )}
              />
            </div>
          ) : null}

          {review.loading && review.status === null ? loadingBlock : null}

          {!review.loading && review.status !== null && total === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-[13px] font-medium text-ink">{t('Working tree clean')}</p>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                {t('There are no staged, unstaged, or untracked changes.')}
              </p>
            </div>
          ) : null}

          {changeGroups(review.status).map((group) => (
            <section key={group.area}>
              <div className="flex items-center gap-2 bg-canvas/40 px-4 py-2">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  {group.area === 'conflicted'
                    ? t('Conflicts')
                    : group.area === 'staged'
                      ? t('Staged')
                      : group.area === 'unstaged'
                        ? t('Changes')
                        : t('Untracked')}
                </h3>
                <span className="font-mono text-[9.5px] text-muted">{group.entries.length}</span>
                {group.area === 'staged' || group.area === 'unstaged' || group.area === 'untracked' ? (
                  <button
                    type="button"
                    disabled={busyPath !== null}
                    onClick={() => void runBatch(
                      group.area === 'staged' ? 'unstage' : 'stage',
                      group.entries,
                    )}
                    className="ml-auto rounded px-2 py-1 text-[10px] font-medium text-muted active:bg-panel-raised active:text-ink disabled:opacity-40"
                  >
                    {group.area === 'staged' ? t('Unstage all') : t('Stage all')}
                  </button>
                ) : null}
              </div>
              {group.entries.map((entry) => (
                <div
                  key={`${entry.area}:${entry.path}`}
                  className="flex min-h-[56px] w-full items-center border-t border-line"
                >
                  <button
                    type="button"
                    onClick={() => onOpenDiff(targetFor(entry, 'changes'))}
                    className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-4 pr-1 text-left active:bg-panel-raised"
                  >
                    <span className={`w-3 shrink-0 text-center font-mono text-[11px] ${TONE_TEXT[statusTone(entry)]}`}>
                      {statusLetter(entry)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[11.5px] text-ink" title={entry.path}>
                        {entry.oldPath !== undefined && entry.oldPath !== entry.path
                          ? `${entry.oldPath} → ${entry.path}`
                          : entry.path}
                      </span>
                    </span>
                    <ChangeStats entry={entry} />
                    <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">›</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyPath !== null}
                    aria-label={group.area === 'conflicted'
                      ? t('Mark {path} resolved', { path: entry.path })
                      : group.area === 'staged'
                        ? t('Unstage {path}', { path: entry.path })
                        : t('Stage {path}', { path: entry.path })}
                    title={group.area === 'conflicted'
                      ? t('Mark resolved')
                      : group.area === 'staged'
                        ? t('Unstage')
                        : t('Stage')}
                    onClick={() => {
                      if (group.area === 'conflicted') void resolveEntry(entry)
                      else void runBatch(group.area === 'staged' ? 'unstage' : 'stage', [entry])
                    }}
                    className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted active:bg-panel-raised disabled:opacity-40"
                  >
                    {busyPath === entry.path ? (
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
                    ) : group.area === 'conflicted' ? (
                      <span className="text-[14px] text-success">✓</span>
                    ) : group.area === 'staged' ? (
                      <span className="text-[15px]">−</span>
                    ) : (
                      <span className="text-[15px]">+</span>
                    )}
                  </button>
                </div>
              ))}
            </section>
          ))}
        </div>
      ) : (
        <div className="pb-6">
          {review.logError !== null ? (
            <div className="px-3 py-2.5">
              <Alert
                type="error"
                showIcon
                message={review.logError}
                action={(
                  <Button size="small" type="text" onClick={review.refresh}>
                    {t('Retry')}
                  </Button>
                )}
              />
            </div>
          ) : null}

          {review.loading && review.log === null ? loadingBlock : null}

          {review.log !== null && review.log.commits.length === 0 ? (
            <p className="px-6 py-10 text-center text-[11.5px] text-muted">{t('No commits yet.')}</p>
          ) : null}

          {review.log?.commits.map((commit) => (
            <div
              key={commit.oid}
              className="border-t border-line px-4 py-3 first:border-t-0"
            >
              <div className="flex items-baseline gap-2">
                <span className="shrink-0 font-mono text-[10px] text-muted">{commit.shortOid}</span>
                <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink">{commit.subject}</span>
                <span className="shrink-0 text-[10px] text-muted">{commitAge(commit.authoredAt)}</span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span className="truncate text-[10.5px] text-muted">{commit.author}</span>
                {commit.refs !== undefined && commit.refs.length > 0 ? (
                  <span className="truncate text-[10px] text-accent">{commit.refs.join(' · ')}</span>
                ) : null}
              </div>
            </div>
          ))}

          {review.log?.hasMore === true ? (
            <p className="px-4 py-3 text-center text-[10.5px] text-muted">
              {t('Older commits are not shown in this view.')}
            </p>
          ) : null}
        </div>
      )}
    </MobileSheet>
  )
}
