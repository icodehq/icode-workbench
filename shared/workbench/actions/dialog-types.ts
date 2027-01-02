import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import type { SessionSelection } from '@shared/workbench/tree-model'

export type WorkbenchDialog =
  | { kind: 'open-folder'; host: Host; initialPath?: string }
  | { kind: 'clone-repository'; host: Host }
  | { kind: 'retry-preparation'; host: Host; repo: Repo }
  | { kind: 'remove-repository'; host: Host; repo: Repo }
  | { kind: 'new-worktree'; host: Host; repo: Repo }
  | { kind: 'new-session'; host: Host; repo: Repo; worktree: Worktree }
  | { kind: 'rename-host'; host: Host }
  | { kind: 'rename-repo'; host: Host; repo: Repo }
  | { kind: 'repository-settings'; host: Host; repo: Repo }
  | {
      kind: 'rename-session'
      host: Host
      repo: Repo
      worktree: Worktree
      session: Session
    }
  | { kind: 'remove-worktree'; host: Host; repo: Repo; worktree: Worktree }
  | { kind: 'revoke-host'; host: Host }

export interface WorkbenchDialogCallbacks {
  onClose: () => void
  onOpenFolder: (host: Host, path?: string) => void
  onRepositoryUpserted: (host: Host, repo: Repo) => void
  onWorktreeCreated: (host: Host, repo: Repo, worktree: Worktree) => void
  onSessionCreated: (
    selection: SessionSelection,
    warnings: string[] | null,
  ) => void
  onHostRenamed: (host: Host) => void
  onRepoRenamed: (host: Host, repo: Repo) => void
  onRepoUpdated?: (host: Host, repo: Repo) => void
  onSessionRenamed: (selection: SessionSelection) => void
  onRepositoryRemoved: (host: Host, repo: Repo) => void
  onWorktreeRemoved: (
    host: Host,
    repo: Repo,
    worktree: Worktree,
    branchDeleteError?: string,
  ) => void
  onHostRevoked: (host: Host) => void
  revokeHost?: (host: Host) => Promise<void>
}
