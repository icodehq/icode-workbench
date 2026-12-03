import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import type { Session } from '../../types/session'
import { Alert, Badge } from '../ui'
import { Detail } from './Detail'
import {
  sessionPrimaryLabel,
  sessionStateLabel,
  sessionStateTone,
  worktreePrimaryLabel,
} from './tree-model'

interface SessionDetailProps {
  host: Host
  repo: Repo
  worktree: Worktree
  session: Session
}

export function SessionDetail({ host, repo, worktree, session }: SessionDetailProps) {
  const title = sessionPrimaryLabel(session)
  const stateLabel = sessionStateLabel(session.state)
  const stateTone = sessionStateTone(session.state)

  return (
    <section className="auth-enter min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
      <header className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">{repo.name || 'Unnamed repository'}</span>
          <span className="text-[11px] text-muted">·</span>
          <span className="text-[11px] text-muted">{worktreePrimaryLabel(worktree)}</span>
          <Badge status={stateTone} text={stateLabel} />
        </div>
      </header>
      {session.error ? (
        <Alert
          className="mt-6 max-w-2xl"
          type="error"
          showIcon
          message={session.error.code || 'Session error'}
          description={session.error.message}
        />
      ) : session.state === 'unavailable' ? (
        <Alert
          className="mt-6 max-w-2xl"
          type="warning"
          showIcon
          message="Session unavailable"
          description="The host could not confirm this session after a restart."
        />
      ) : null}
      <dl className="workbench-panel mt-8 grid max-w-2xl gap-4 rounded-lg border border-line bg-panel p-5 sm:grid-cols-2">
        <Detail label="Host" value={host.name} />
        <Detail label="Repository" value={repo.name || 'Unknown'} />
        <Detail label="Worktree" value={worktreePrimaryLabel(worktree)} />
        <Detail label="Harness" value={session.harness || 'Unknown'} />
        <Detail label="Provider" value={session.providerId || 'Unknown'} mono />
        <Detail label="State" value={stateLabel} />
        <Detail label="Exit code" value={session.exitCode === null ? '—' : String(session.exitCode)} />
        <Detail label="Resume" value={session.resumeAvailable ? 'Yes' : 'No'} />
        <Detail label="Created" value={new Date(session.createdAt).toLocaleString()} />
        <Detail label="Updated" value={new Date(session.updatedAt).toLocaleString()} />
      </dl>
    </section>
  )
}
