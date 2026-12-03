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
