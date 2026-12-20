export type ReviewSide = 'new' | 'old'
export type ReviewScope = 'staged' | 'unstaged' | 'untracked' | 'conflict'

/** One comment in a line-anchored review thread. */
export interface ReviewComment {
  id: string
  body: string
  createdAt: number
  updatedAt: number
  /** Set once the comment was handed to an agent session. */
  sentAt?: number
  sentToSessionId?: string
  sentToLabel?: string
}

/** One review thread anchored to a file line. */
export interface ReviewThread {
  id: string
  worktreeId: string
  filePath: string
  oldPath?: string
  side: ReviewSide
  line: number
  excerpt: string
  scope: ReviewScope
  comments: ReviewComment[]
  resolvedAt?: number
  createdAt: number
  updatedAt: number
}

export interface ReviewFileView {
  filePath: string
  diffHash: string
  viewedAt: number
}

export interface ReviewSnapshot {
  threads: ReviewThread[]
  views: ReviewFileView[]
}

export interface CreateReviewThreadInput {
  filePath: string
  oldPath?: string
  side: ReviewSide
  line: number
  excerpt: string
  scope: ReviewScope
  body: string
}

export interface TerminalPromptResult {
  status: 'sent' | 'partial' | 'pasted' | string
  pasted: boolean
  submitted: boolean
  reason?: string
}
