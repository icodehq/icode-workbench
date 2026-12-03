import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import { Alert, Badge } from '../ui'
import { Detail } from './Detail'
import {
  worktreeBranchLabel,
  worktreeKindLabel,
  worktreePrimaryLabel,
  worktreeStateLabel,
  worktreeStateTone,
} from './tree-model'

interface WorktreeDetailProps {
  host: Host
  repo: Repo
  worktree: Worktree
}

export function WorktreeDetail({ host, repo, worktree }: WorktreeDetailProps) {
  const title = worktreePrimaryLabel(worktree)
  const stateLabel = worktreeStateLabel(worktree.state)
  const stateTone = worktreeStateTone(worktree.state)
  const kindLabel = worktreeKindLabel(worktree)
  const inProgress = worktree.state === 'creating' || worktree.state === 'removing'
  const needsAttention = !inProgress && worktree.state !== 'ready'
  const showAlert = needsAttention || (inProgress && Boolean(worktree.stateDetail))

  return (
    <section className="auth-enter min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
      <header className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">{repo.name || 'Unnamed repository'}</span>
          <span className="text-[11px] text-muted">·</span>
          <span className="text-[11px] text-muted">{kindLabel}</span>
          <Badge status={stateTone} text={stateLabel} />
        </div>
      </header>
      {showAlert ? (
        <Alert
          className="mt-6 max-w-2xl"
          type={needsAttention ? 'warning' : 'info'}
          showIcon
          message={needsAttention ? `${stateLabel} worktree` : stateLabel}
          description={worktree.stateDetail || (needsAttention ? 'This worktree is not ready for sessions.' : undefined)}
        />
      ) : null}
      <dl className="workbench-panel mt-8 grid max-w-2xl gap-4 rounded-lg border border-line bg-panel p-5 sm:grid-cols-2">
        <Detail label="Host" value={host.name} />
        <Detail label="Repository" value={repo.name || 'Unknown'} />
        <Detail label="Path" value={worktree.path || 'Unknown'} mono className="sm:col-span-2" />
        <Detail label="Branch" value={worktreeBranchLabel(worktree)} />
        <Detail label="Kind" value={kindLabel} />
        <Detail label="State" value={stateLabel} />
        <Detail label="Base ref" value={worktree.baseRef || 'Unknown'} />
        <Detail label="Locked" value={worktree.locked ? 'Yes' : 'No'} />
      </dl>
    </section>
  )
}
