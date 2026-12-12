import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import type { Session } from '@shared/client/types/session'
import {
  emptySidebarOrder,
  orderIds,
  type SidebarOrder,
} from '@shared/workbench/sidebar-order'
import { attentionReason } from './attention'
import { translate as tr } from '../../i18n'

export type WorkbenchSelection =
  | { kind: 'host'; host: Host }
  | { kind: 'repo'; host: Host; repo: Repo }
  | { kind: 'worktree'; host: Host; repo: Repo; worktree: Worktree }
  | { kind: 'session'; host: Host; repo: Repo; worktree: Worktree; session: Session }

export type HostSelection = Extract<WorkbenchSelection, { kind: 'host' }>
export type RepoSelection = Extract<WorkbenchSelection, { kind: 'repo' }>
export type WorktreeSelection = Extract<WorkbenchSelection, { kind: 'worktree' }>
export type SessionSelection = Extract<WorkbenchSelection, { kind: 'session' }>

export type ParsedWorkbenchKey =
  | { kind: 'host'; hostId: string }
  | { kind: 'repo'; hostId: string; repoId: string }
  | { kind: 'worktree'; hostId: string; repoId: string; worktreeId: string }
  | { kind: 'session'; hostId: string; repoId: string; worktreeId: string; sessionId: string }
  | { kind: 'empty-host'; hostId: string }
  | { kind: 'empty-worktrees'; hostId: string; repoId: string }
  | { kind: 'empty-sessions'; hostId: string; repoId: string; worktreeId: string }

export type WorktreeStateTone = 'success' | 'processing' | 'warning'
export type SessionStateTone = 'success' | 'processing' | 'default' | 'error' | 'warning'

export interface WorktreeSessionSummary {
  count: number
  label: string
  tone: SessionStateTone
  attention: boolean
}

export interface SessionRow {
  key: string
  session: Session
  label: string
  stateLabel: string
  stateTone: SessionStateTone
}

export interface WorktreeRow {
  key: string
  worktree: Worktree
  label: string
  isPrimary: boolean
  stateLabel: string
  stateTone: WorktreeStateTone
  sessions: SessionRow[] | null
  sessionSummary: WorktreeSessionSummary | null
  emptySessions: boolean
  truncatedSessions: boolean
}

export interface RepoRow {
  key: string
  repo: Repo
  primary: string
  secondary: string
  worktrees: WorktreeRow[] | null
  emptyWorktrees: boolean
  truncatedWorktrees: boolean
  missingPrimary: boolean
}

export interface HostRow {
  key: string
  host: Host
  repos: RepoRow[] | null
  emptyRepos: boolean
}

export interface WorkbenchData {
  hosts: Host[]
  reposByHost: Record<string, Repo[]>
  worktreesByRepo: Record<string, Worktree[]>
  truncatedByRepo: Record<string, boolean>
  sessionsByWorktree: Record<string, Session[]>
  truncatedByWorktree: Record<string, boolean>
}

export function hostKey(hostId: string): string {
  return `host:${hostId}`
}

export function repoKey(hostId: string, repoId: string): string {
  return `repo:${hostId}:${repoId}`
}

export function worktreeKey(hostId: string, repoId: string, worktreeId: string): string {
  return `worktree:${hostId}:${repoId}:${worktreeId}`
}

export function sessionKey(
  hostId: string,
  repoId: string,
  worktreeId: string,
  sessionId: string,
): string {
  return `session:${hostId}:${repoId}:${worktreeId}:${sessionId}`
}

export function emptyHostKey(hostId: string): string {
  return `empty-host:${hostId}`
}

export function emptyWorktreesKey(hostId: string, repoId: string): string {
  return `empty-worktrees:${hostId}:${repoId}`
}

export function emptySessionsKey(hostId: string, repoId: string, worktreeId: string): string {
  return `empty-sessions:${hostId}:${repoId}:${worktreeId}`
}

export function truncatedSessionsKey(hostId: string, repoId: string, worktreeId: string): string {
  return `truncated-sessions:${hostId}:${repoId}:${worktreeId}`
}

export function missingPrimaryKey(hostId: string, repoId: string): string {
  return `missing-primary:${hostId}:${repoId}`
}

export function truncatedWorktreesKey(hostId: string, repoId: string): string {
  return `truncated-worktrees:${hostId}:${repoId}`
}

export function parseWorkbenchKey(key: string): ParsedWorkbenchKey | null {
  const parts = key.split(':')
  if (parts[0] === 'host' && parts.length === 2 && parts[1]) {
    return { kind: 'host', hostId: parts[1] }
  }
  if (parts[0] === 'repo' && parts.length === 3 && parts[1] && parts[2]) {
    return { kind: 'repo', hostId: parts[1], repoId: parts[2] }
  }
  if (parts[0] === 'worktree' && parts.length === 4 && parts[1] && parts[2] && parts[3]) {
    return { kind: 'worktree', hostId: parts[1], repoId: parts[2], worktreeId: parts[3] }
  }
  if (parts[0] === 'session' && parts.length === 5 && parts[1] && parts[2] && parts[3] && parts[4]) {
    return {
      kind: 'session',
      hostId: parts[1],
      repoId: parts[2],
      worktreeId: parts[3],
      sessionId: parts[4],
    }
  }
  if (parts[0] === 'empty-host' && parts.length === 2 && parts[1]) {
    return { kind: 'empty-host', hostId: parts[1] }
  }
  if (parts[0] === 'empty-worktrees' && parts.length === 3 && parts[1] && parts[2]) {
    return { kind: 'empty-worktrees', hostId: parts[1], repoId: parts[2] }
  }
  if (parts[0] === 'empty-sessions' && parts.length === 4 && parts[1] && parts[2] && parts[3]) {
    return { kind: 'empty-sessions', hostId: parts[1], repoId: parts[2], worktreeId: parts[3] }
  }
  return null
}

export function selectionKey(selection: WorkbenchSelection): string {
  if (selection.kind === 'host') return hostKey(selection.host.id)
  if (selection.kind === 'repo') return repoKey(selection.host.id, selection.repo.id)
  if (selection.kind === 'worktree') return worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id)
  return sessionKey(
    selection.host.id,
    selection.repo.id,
    selection.worktree.id,
    selection.session.id,
  )
}

export function repoPrimaryLabel(repo: Repo): string {
  return repo.defaultBranch.trim() || repo.name.trim() || tr('Unknown branch')
}

export function repoSecondaryLabel(repo: Repo): string {
  const primary = repoPrimaryLabel(repo)
  const name = repo.name.trim()
  return name && name !== primary ? name : ''
}

export function worktreePrimaryLabel(worktree: Worktree): string {
  return worktree.branch.trim() || pathBasename(worktree.path) || tr('Detached worktree')
}

export function worktreeBranchLabel(worktree: Worktree): string {
  return worktree.branch.trim() || tr('Detached')
}

export function worktreeKindLabel(worktree: Worktree): string {
  if (worktree.kind === 'primary') return tr('Primary checkout')
  if (worktree.kind === 'managed') return tr('Managed worktree')
  return tr('Worktree')
}

export function worktreeStateLabel(state: string): string {
  switch (state) {
    case 'creating': return tr('Creating')
    case 'ready': return tr('Ready')
    case 'removing': return tr('Removing')
    case 'missing': return tr('Missing')
    case 'inconsistent': return tr('Inconsistent')
    default:
      return state ? state.charAt(0).toUpperCase() + state.slice(1) : tr('Unknown')
  }
}

export function worktreeStateTone(state: string): WorktreeStateTone {
  if (state === 'ready') return 'success'
  if (state === 'creating' || state === 'removing') return 'processing'
  return 'warning'
}

export function sessionPrimaryLabel(session: Session): string {
  return session.title.trim() || tr('Session')
}

export function sessionStateLabel(state: string): string {
  switch (state) {
    case 'starting': return tr('Starting')
    case 'live': return tr('Running')
    case 'exited': return tr('Stopped')
    case 'failed': return tr('Failed')
    case 'unavailable': return tr('Unavailable')
    default:
      return state ? state.charAt(0).toUpperCase() + state.slice(1) : tr('Unknown')
  }
}

/**
 * The row status. A real non-signal exit (1–127) carries its code; signal
 * exits (128+N, such as the SIGHUP a shutdown produces) read as a plain stop.
 */
export function sessionStateDetail(session: Session): string {
  if (
    session.state === 'exited'
    && session.exitCode !== null
    && session.exitCode > 0
    && session.exitCode < 128
    && !session.exitRequested
  ) {
    return tr('Stopped (exit {code})', { code: session.exitCode })
  }
  if (session.state === 'unavailable') {
    const label = session.error?.code === 'host_restarted'
      ? tr('Host restarted')
      : tr('Unavailable')
    return session.resumeAvailable ? `${label} · ${tr('Resumable')}` : label
  }
  return sessionStateLabel(session.state)
}

function sessionStateToneFor(session: Session): SessionStateTone {
  if (
    session.state === 'exited'
    && session.exitCode !== null
    && session.exitCode > 0
    && session.exitCode < 128
    && !session.exitRequested
  ) {
    return 'warning'
  }
  return sessionStateTone(session.state)
}

export function sessionStateTone(state: string): SessionStateTone {
  if (state === 'live') return 'success'
  if (state === 'starting') return 'processing'
  if (state === 'exited') return 'default'
  if (state === 'failed') return 'error'
  return 'warning'
}

function summaryToneForAttention(tone: 'danger' | 'warning' | 'success'): SessionStateTone {
  if (tone === 'danger') return 'error'
  if (tone === 'warning') return 'warning'
  return 'success'
}

/**
 * One readable line for all sessions under a worktree. Attention outranks
 * running, which outranks failures and ordinary stops. Null when there is no
 * loaded session list; an empty list is rendered as "No sessions" by the view.
 */
export function worktreeSessionSummary(
  sessions: readonly Session[],
): WorktreeSessionSummary | null {
  if (sessions.length === 0) return null
  const count = sessions.length
  if (count === 1) {
    const session = sessions[0]
    if (session === undefined) return null
    const reason = attentionReason(session)
    return {
      count,
      label: reason?.label ?? sessionStateDetail(session),
      tone: reason === null ? sessionStateToneFor(session) : summaryToneForAttention(reason.tone),
      attention: reason !== null,
    }
  }

  const reasons = sessions
    .map((session) => attentionReason(session))
    .filter((reason) => reason !== null)
  if (reasons.length > 0) {
    return {
      count,
      label: `${tr('{count} sessions', { count })} · ${
        reasons.length === 1
          ? tr('1 needs you')
          : tr('{count} need you', { count: reasons.length })
      }`,
      tone: reasons.some((reason) => reason.tone === 'danger')
        ? 'error'
        : reasons.some((reason) => reason.tone === 'warning')
          ? 'warning'
          : 'success',
      attention: true,
    }
  }

  const running = sessions.filter(
    (session) => session.state === 'live' || session.state === 'starting',
  ).length
  if (running > 0) {
    return {
      count,
      label: `${tr('{count} sessions', { count })} · ${
        running === 1
          ? tr('1 running')
          : tr('{count} running', { count: running })
      }`,
      tone: 'success',
      attention: false,
    }
  }

  const failed = sessions.filter((session) => session.state === 'failed').length
  if (failed > 0) {
    return {
      count,
      label: `${tr('{count} sessions', { count })} · ${tr('{count} failed', { count: failed })}`,
      tone: 'error',
      attention: false,
    }
  }

  const unavailable = sessions.filter((session) => session.state === 'unavailable').length
  if (unavailable > 0) {
    return {
      count,
      label: `${tr('{count} sessions', { count })} · ${
        tr('{count} unavailable', { count: unavailable })
      }`,
      tone: 'warning',
      attention: false,
    }
  }

  return {
    count,
    label: `${tr('{count} sessions', { count })} · ${tr('Stopped')}`,
    tone: 'default',
    attention: false,
  }
}

export {
  isTerminalSessionState,
  sessionActionAvailability,
  type SessionActionAvailability,
  type SessionActionKind,
} from '@shared/session/session-status'

export function buildHostRows(
  data: WorkbenchData,
  order: SidebarOrder = emptySidebarOrder(),
): HostRow[] {
  const byId = new Map(data.hosts.map((host) => [host.id, host]))
  return orderIds(data.hosts.map((host) => host.id), order.hosts).flatMap((hostId) => {
    const host = byId.get(hostId)
    if (host === undefined) return []
    const repos = data.reposByHost[host.id]
    return [{
      key: hostKey(host.id),
      host,
      emptyRepos: repos !== undefined && repos.length === 0,
      repos: repos === undefined
        ? null
        : orderedRows(repos, order.projects[host.id]).map((repo) =>
            buildRepoRow(host, repo, data, order)),
    }]
  })
}

function orderedRows<T extends { id: string }>(
  rows: readonly T[],
  stored: readonly string[] | undefined,
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return orderIds(rows.map((row) => row.id), stored).flatMap((id) => {
    const row = byId.get(id)
    return row === undefined ? [] : [row]
  })
}

function buildRepoRow(
  host: Host,
  repo: Repo,
  data: WorkbenchData,
  order: SidebarOrder,
): RepoRow {
  const key = repoKey(host.id, repo.id)
  const worktrees = data.worktreesByRepo[key]
  const truncated = data.truncatedByRepo[key] === true
  const ordered = worktrees === undefined
    ? null
    : orderWorktrees(worktrees, order.worktrees[key])
  return {
    key,
    repo,
    primary: repoPrimaryLabel(repo),
    secondary: repoSecondaryLabel(repo),
    worktrees: ordered === null
      ? null
      : ordered.map((worktree) => buildWorktreeRow(host, repo, worktree, data, order)),
    emptyWorktrees: ordered !== null && ordered.length === 0,
    truncatedWorktrees: truncated,
    missingPrimary: ordered !== null
      && !truncated
      && ordered.length > 0
      && !ordered.some((worktree) => worktree.kind === 'primary'),
  }
}

function buildWorktreeRow(
  host: Host,
  repo: Repo,
  worktree: Worktree,
  data: WorkbenchData,
  order: SidebarOrder,
): WorktreeRow {
  const key = worktreeKey(host.id, repo.id, worktree.id)
  const sessions = data.sessionsByWorktree[key]
  const truncated = data.truncatedByWorktree[key] === true
  return {
    key,
    worktree,
    label: worktreePrimaryLabel(worktree),
    isPrimary: worktree.kind === 'primary',
    stateLabel: worktreeStateLabel(worktree.state),
    stateTone: worktreeStateTone(worktree.state),
    sessions: sessions === undefined
      ? null
      : orderedRows(sessions, order.sessions[key]).map((session) => ({
          key: sessionKey(host.id, repo.id, worktree.id, session.id),
          session,
          label: sessionPrimaryLabel(session),
          stateLabel: sessionStateDetail(session),
          stateTone: sessionStateToneFor(session),
        })),
    sessionSummary: sessions === undefined ? null : worktreeSessionSummary(sessions),
    emptySessions: sessions !== undefined && sessions.length === 0,
    truncatedSessions: truncated,
  }
}

/**
 * Fill worktree session caches from the host-wide fleet list so a collapsed
 * worktree can show its summary and expand without another host round trip.
 * Loaded per-worktree lists stay authoritative.
 */
export function mergeFleetSessions(
  data: WorkbenchData,
  fleetSessionsByHost: Record<string, Session[]>,
): WorkbenchData {
  const byHostWorktree = new Map<string, Session[]>()
  for (const [hostId, sessions] of Object.entries(fleetSessionsByHost)) {
    for (const session of sessions) {
      const key = `${hostId}:${session.worktreeId}`
      const list = byHostWorktree.get(key)
      if (list === undefined) byHostWorktree.set(key, [session])
      else list.push(session)
    }
  }
  let sessionsByWorktree: Record<string, Session[]> | undefined
  for (const [repoKeyValue, worktrees] of Object.entries(data.worktreesByRepo)) {
    const parsed = parseWorkbenchKey(repoKeyValue)
    if (parsed?.kind !== 'repo' || fleetSessionsByHost[parsed.hostId] === undefined) continue
    for (const worktree of worktrees) {
      const sessionKeyValue = worktreeKey(parsed.hostId, parsed.repoId, worktree.id)
      if (data.sessionsByWorktree[sessionKeyValue] !== undefined) continue
      sessionsByWorktree ??= { ...data.sessionsByWorktree }
      sessionsByWorktree[sessionKeyValue] =
        byHostWorktree.get(`${parsed.hostId}:${worktree.id}`) ?? []
    }
  }
  return sessionsByWorktree === undefined
    ? data
    : { ...data, sessionsByWorktree }
}

function orderWorktrees(
  worktrees: readonly Worktree[],
  stored: readonly string[] | undefined,
): Worktree[] {
  const primary = worktrees.filter((worktree) => worktree.kind === 'primary')
  const managed = worktrees.filter((worktree) => worktree.kind !== 'primary')
  return [...primary, ...orderedRows(managed, stored)]
}

export function resolveSelection(
  key: string,
  data: WorkbenchData,
): WorkbenchSelection | null {
  const parsed = parseWorkbenchKey(key)
  if (
    !parsed ||
    parsed.kind === 'empty-host' ||
    parsed.kind === 'empty-worktrees' ||
    parsed.kind === 'empty-sessions'
  ) return null
  const host = data.hosts.find((entry) => entry.id === parsed.hostId)
  if (!host) return null
  if (parsed.kind === 'host') return { kind: 'host', host }

  const repo = data.reposByHost[parsed.hostId]?.find((entry) => entry.id === parsed.repoId)
  if (!repo) return null
  if (parsed.kind === 'repo') return { kind: 'repo', host, repo }

  const repoKeyValue = repoKey(parsed.hostId, parsed.repoId)
  const worktree = data.worktreesByRepo[repoKeyValue]?.find((entry) => entry.id === parsed.worktreeId)
  if (!worktree) return null
  if (parsed.kind === 'worktree') return { kind: 'worktree', host, repo, worktree }

  const worktreeKeyValue = worktreeKey(parsed.hostId, parsed.repoId, parsed.worktreeId)
  const session = data.sessionsByWorktree[worktreeKeyValue]?.find((entry) => entry.id === parsed.sessionId)
  return session ? { kind: 'session', host, repo, worktree, session } : null
}

function pathBasename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}
