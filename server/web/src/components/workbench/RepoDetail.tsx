import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import { Alert, Badge } from '../ui'
import { Detail } from './Detail'
import { repoPrimaryLabel } from './tree-model'

interface RepoDetailProps {
  host: Host
  repo: Repo
}

export function RepoDetail({ host, repo }: RepoDetailProps) {
  const branch = repoPrimaryLabel(repo)
  const repoName = repo.name.trim() || 'Unnamed repository'

  return (
    <section className="auth-enter min-h-0 flex-1 overflow-y-auto p-6 md:p-10">
      <header className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">{branch}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">{repoName}</span>
          <Badge
            status={repo.available ? 'success' : 'warning'}
            text={repo.available ? 'Available' : 'Unavailable'}
          />
        </div>
      </header>
      {!repo.available ? (
        <Alert
          className="mt-6 max-w-2xl"
          type="warning"
          showIcon
          message="Repository unavailable"
          description={repo.problem || 'The repository path is unavailable on this host.'}
        />
      ) : null}
      <dl className="workbench-panel mt-8 grid max-w-2xl gap-4 rounded-lg border border-line bg-panel p-5 sm:grid-cols-2">
        <Detail label="Host" value={host.name} />
        <Detail label="Name" value={repoName} />
        <Detail label="Path" value={repo.path || 'Unknown'} mono className="sm:col-span-2" />
        <Detail label="Default branch" value={branch} />
        <Detail label="Availability" value={repo.available ? 'Available' : 'Unavailable'} />
      </dl>
    </section>
  )
}
