import type { GitStatusArea, GitStatusKind } from '@shared/client/types/git'
import { isReviewTab, type ReviewTab } from './review-model'

export interface SessionView {
  kind: 'session'
  hostId: string
  sessionId: string
  sheet: ReviewTab | null
}

export interface ReviewTargetView {
  hostId: string
  sessionId: string
  worktreeId: string
  path: string
  oldPath?: string
  /** Present when the file has a working-tree change. */
  scope?: GitStatusArea
  status?: GitStatusKind
  conflicted?: boolean
  /** Git status revision used for optimistic discard checks. */
  revision?: string
  /** The sheet tab Back should land on when history is unavailable. */
  returnTab: ReviewTab
}

export interface FileView extends ReviewTargetView {
  kind: 'file'
}

export interface DiffView extends ReviewTargetView {
  kind: 'diff'
  /** A diff always belongs to a working-tree change. */
  scope: GitStatusArea
  status: GitStatusKind
  /** Opened from a read-only file preview; staging actions are hidden. */
  fromFile?: boolean
}

export type FileTarget = Omit<FileView, 'kind'>
export type DiffTarget = Omit<DiffView, 'kind'>

export type MobileView =
  | { kind: 'home' }
  | SessionView
  | FileView
  | DiffView

export interface MobileHistoryState {
  app: 'icode'
  view: MobileView
}

const SCOPES: readonly GitStatusArea[] = ['staged', 'unstaged', 'untracked', 'conflicted']
const STATUSES: readonly GitStatusKind[] = [
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'unmerged',
  'untracked',
]

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function isScope(value: unknown): value is GitStatusArea {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value)
}

function isStatus(value: unknown): value is GitStatusKind {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

/** Base fields for a file or diff, with optional change metadata. */
function reviewTarget(value: Record<string, unknown>): ReviewTargetView | null {
  if (
    typeof value.hostId !== 'string'
    || typeof value.sessionId !== 'string'
    || typeof value.worktreeId !== 'string'
    || typeof value.path !== 'string'
    || !isReviewTab(value.returnTab)
  ) {
    return null
  }
  if (value.scope !== undefined && !isScope(value.scope)) return null
  if (value.status !== undefined && !isStatus(value.status)) return null
  return {
    hostId: value.hostId,
    sessionId: value.sessionId,
    worktreeId: value.worktreeId,
    path: value.path,
    ...(typeof value.oldPath === 'string' ? { oldPath: value.oldPath } : {}),
    ...(value.scope !== undefined ? { scope: value.scope } : {}),
    ...(value.status !== undefined ? { status: value.status } : {}),
    ...(value.conflicted === true ? { conflicted: true } : {}),
    ...(typeof value.revision === 'string' ? { revision: value.revision } : {}),
    returnTab: value.returnTab,
  }
}

export function parseMobileHistoryState(value: unknown): MobileView | null {
  if (!isObject(value) || value.app !== 'icode') return null
  const view = value.view
  if (!isObject(view)) return null
  if (view.kind === 'home') return { kind: 'home' }
  if (view.kind === 'session') {
    if (typeof view.hostId !== 'string' || typeof view.sessionId !== 'string') return null
    const sheet = view.sheet === null || isReviewTab(view.sheet) ? view.sheet : null
    return {
      kind: 'session',
      hostId: view.hostId,
      sessionId: view.sessionId,
      sheet,
    }
  }
  if (view.kind === 'file') {
    const target = reviewTarget(view)
    if (target === null) return null
    return { kind: 'file', ...target }
  }
  if (view.kind === 'diff') {
    const target = reviewTarget(view)
    if (target === null || target.scope === undefined || target.status === undefined) return null
    return {
      kind: 'diff',
      ...target,
      scope: target.scope,
      status: target.status,
      ...(view.fromFile === true ? { fromFile: true } : {}),
    }
  }
  return null
}

export function historyState(view: MobileView): MobileHistoryState {
  return { app: 'icode', view }
}

export function isNonHomeState(value: unknown): boolean {
  const view = parseMobileHistoryState(value)
  return view !== null && view.kind !== 'home'
}
