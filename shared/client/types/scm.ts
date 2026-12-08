import type { GitStatusArea, GitStatusKind } from './git'

/** One path selected for a batch staging or discard operation. */
export interface GitPathTarget {
  path: string
  oldPath?: string
  area: GitStatusArea
  status: GitStatusKind
  conflicted?: boolean
}

export interface GitPathOutcome {
  path: string
  oldPath?: string
  outcome: 'applied' | 'skipped' | 'failed' | string
  reason?: string
}

export interface GitBatchResult {
  outcomes: GitPathOutcome[]
  applied: number
  skipped: number
  failed: number
}

export interface GitCommitResult {
  oid: string
  shortOid: string
  subject: string
  files: number
}

export interface GitRemote {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface GitUpstreamResult {
  branch?: string
  upstream?: string
  remote?: string
  remoteBranch?: string
}

export type GitOperationKind =
  | ''
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'bisect'

export interface GitIntegrationResult {
  conflict: boolean
  files?: string[]
  headOid?: string
}

export type GitResetMode = 'soft' | 'mixed' | 'hard'
