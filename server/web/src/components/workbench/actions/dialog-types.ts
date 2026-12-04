import type { Host } from '../../../types/host'
import type { Repo } from '../../../types/repo'
import type { Session } from '../../../types/session'
import type { Worktree } from '../../../types/worktree'
import type { SessionSelection } from '../tree-model'

export type WorkbenchDialog =
  | { kind: 'add-repository'; host: Host }
  | { kind: 'new-worktree'; host: Host; repo: Repo }
  | { kind: 'new-session'; host: Host; repo: Repo; worktree: Worktree }
  | { kind: 'rename-host'; host: Host }
  | { kind: 'rename-repo'; host: Host; repo: Repo }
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
  onRepoCreated: (host: Host, repo: Repo) => void
  onWorktreeCreated: (host: Host, repo: Repo, worktree: Worktree) => void
  onSessionCreated: (
    selection: SessionSelection,
    warnings: string[] | null,
  ) => void
  onHostRenamed: (host: Host) => void
  onRepoRenamed: (host: Host, repo: Repo) => void
  onSessionRenamed: (selection: SessionSelection) => void
  onWorktreeRemoved: (
    host: Host,
    repo: Repo,
    worktree: Worktree,
    branchDeleteError?: string,
  ) => void
  onHostRevoked: (host: Host) => void
}
