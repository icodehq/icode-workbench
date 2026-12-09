export type WorktreeKind = 'primary' | 'managed'

export type WorktreeState =
  | 'creating'
  | 'ready'
  | 'removing'
  | 'missing'
  | 'inconsistent'

export interface Worktree {
  id: string
  repoId: string
  kind: WorktreeKind
  path: string
  branch: string
  baseRef: string
  baseOid: string
  state: WorktreeState
  stateDetail?: string
  locked: boolean
  createdAt: string
  updatedAt: string
}

export interface WorktreeRemovalPreview {
  pathExists: boolean
  dirtyFiles: number
  dirtyExact: boolean
  unmergedCommits: number
  branch: string
  branchExists: boolean
  /** Sessions attached to the worktree; removing it deletes them too. */
  sessionCount: number
}

export interface WorktreeRemovalResult {
  worktreeId: string
  branchDeleted: boolean
  branchDeleteError?: string
}
