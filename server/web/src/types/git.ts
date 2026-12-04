export type GitStatusArea = 'staged' | 'unstaged' | 'untracked' | 'conflicted'

export type GitStatusKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'unmerged'
  | 'untracked'

export interface GitStatusEntry {
  path: string
  oldPath?: string
  code: string
  area: GitStatusArea
  status: GitStatusKind
  additions?: number
  deletions?: number
  binary?: boolean
}

export interface GitStatus {
  branch?: string
  headOid?: string
  upstream?: string
  ahead: number
  behind: number
  staged: GitStatusEntry[]
  unstaged: GitStatusEntry[]
  untracked: GitStatusEntry[]
  conflicted: GitStatusEntry[]
  clean: boolean
  statusLength: number
  didHitLimit?: boolean
  revision?: string
}

export interface GitDiff {
  patch: string
  truncated: boolean
  binary?: boolean
  additions?: number
  deletions?: number
}

export interface GitFileAtRevision {
  rev: string
  oid: string
  text?: string
  binary: boolean
  tooLarge: boolean
}

export type GitApplyPatchMode = 'stage' | 'unstage' | 'discard'

export interface GitApplyPatchResult {
  path: string
  mode: GitApplyPatchMode
}

export interface GitBlameLine {
  line: number
  oid: string
  author: string
  authorTime: number
  summary: string
  committed: boolean
}

export interface GitBlameResult {
  lines: GitBlameLine[]
  truncated: boolean
}

export interface GitLogEntry {
  oid: string
  shortOid: string
  parents?: string[]
  author: string
  authorEmail?: string
  authoredAt: number
  refs?: string[]
  subject: string
}

export interface GitLog {
  branch?: string
  headOid?: string
  upstream?: string
  ahead: number
  behind: number
  commits: GitLogEntry[]
  hasMore: boolean
  nextSkip: number
}

export interface GitCommitFile {
  path: string
  oldPath?: string
  status: string
  additions?: number
  deletions?: number
  binary?: boolean
}

export interface GitCommitDetail {
  oid: string
  shortOid: string
  parents?: string[]
  author: string
  authorEmail?: string
  authoredAt: number
  subject: string
  body?: string
  parentOid?: string
  files: GitCommitFile[]
  additions: number
  deletions: number
  truncated: boolean
}
