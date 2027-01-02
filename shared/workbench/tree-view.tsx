import { Badge, type TreeNode } from '@shared/ui'
import type { ActivitySummary } from '@shared/client/types/session'
import { isTerminalSessionState } from '@shared/session/session-status'
import {
  emptyHostKey,
  emptyWorktreesKey,
  missingPrimaryKey,
  repoSecondaryLabel,
  truncatedSessionsKey,
  truncatedWorktreesKey,
  type HostRow,
  type RepoRow,
  type SessionRow,
  type SessionStateTone,
  type WorktreeRow,
} from './tree-model'
import { attentionReason } from './attention'
import { RepoIcon, ServerIcon, WorktreeIcon } from '@shared/workbench/icons'
import { HarnessAvatar } from './harness-avatar'
import { translate as tr } from '@shared/i18n'

export function buildWorkbenchTreeData(rows: HostRow[]): TreeNode[] {
  return rows.map((row) => ({
    key: row.key,
    kind: 'host',
    isLeaf: false,
    icon: <ServerIcon />,
    menu: true,
    menuLabel: row.host.name,
    ariaLabel: `${row.host.name}, ${tr(row.host.online ? 'Online' : 'Offline')}`,
    title: (
      <span className="tree-node-main">
        <span className="tree-node-line">
          <span className="tree-node-name" title={row.host.name}>{row.host.name}</span>
          <Badge
            className="shrink-0"
            status={row.host.online ? 'success' : 'default'}
            text={row.host.online ? tr('Online') : tr('Offline')}
          />
        </span>
      </span>
    ),
    children: row.repos === null
      ? undefined
      : row.repos.length === 0
        ? [{
            key: emptyHostKey(row.host.id),
            kind: 'placeholder',
            title: <span className="tree-empty-note">{tr('No repositories')}</span>,
            isLeaf: true,
            selectable: false,
          }]
        : row.repos.map((repoRow) => buildRepoNode(row, repoRow)),
  }))
}

/** Join accessible-label fragments with commas; skip blanks and repeats. */
function joinAriaParts(parts: readonly (string | null | undefined)[]): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    const value = part?.trim() ?? ''
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out.join(', ')
}

function buildRepoNode(hostRow: HostRow, repoRow: RepoRow): TreeNode {
  const secondary = repoSecondaryLabel(repoRow.repo)
  const stateBadges: { status: 'processing' | 'error' | 'warning'; label: string }[] = []
  if (repoRow.repo.preparation?.state === 'preparing') {
    stateBadges.push({ status: 'processing', label: tr('Preparing') })
  }
  if (repoRow.repo.preparation?.state === 'failed') {
    stateBadges.push({ status: 'error', label: tr('Preparation failed') })
  }
  if (!repoRow.repo.available) {
    stateBadges.push({ status: 'warning', label: tr('Unavailable') })
  }
  return {
    key: repoRow.key,
    kind: 'repo',
    isLeaf: false,
    icon: <RepoIcon />,
    menu: true,
    menuLabel: repoRow.primary,
    ariaLabel: joinAriaParts([repoRow.primary, secondary, ...stateBadges.map((badge) => badge.label)]),
    title: (
      <span className="tree-node-main" title={repoRow.repo.path}>
        <span className="tree-node-line">
          <span className="tree-node-name" title={repoRow.primary}>{repoRow.primary}</span>
          {secondary !== '' ? (
            <span className="tree-repo-branch" title={secondary}>{secondary}</span>
          ) : null}
          {stateBadges.map((badge) => (
            <Badge
              key={badge.label}
              className="tree-state-badge shrink-0"
              status={badge.status}
              text={badge.label}
            />
          ))}
        </span>
      </span>
    ),
    children: repoRow.worktrees === null
      ? undefined
      : [
          ...(repoRow.missingPrimary ? [{
            key: missingPrimaryKey(hostRow.host.id, repoRow.repo.id),
            kind: 'placeholder',
            title: <span className="tree-empty-note text-warning">{tr('Primary checkout not found')}</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
          ...(repoRow.emptyWorktrees
            ? [{
                key: emptyWorktreesKey(hostRow.host.id, repoRow.repo.id),
                kind: 'placeholder',
                title: <span className="tree-empty-note">{tr('No worktrees')}</span>,
                isLeaf: true,
                selectable: false,
              }]
            : repoRow.worktrees.map((worktreeRow) => buildWorktreeNode(hostRow, repoRow, worktreeRow))),
          ...(repoRow.truncatedWorktrees ? [{
            key: truncatedWorktreesKey(hostRow.host.id, repoRow.repo.id),
            kind: 'placeholder',
            title: <span className="tree-empty-note">{tr('Showing first 1,000 worktrees')}</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
        ],
  }
}

function buildWorktreeNode(hostRow: HostRow, repoRow: RepoRow, row: WorktreeRow): TreeNode {
  const summary = row.sessionSummary
  const quietSummary = summary !== null && !summary.attention && summary.tone === 'default'
  const visibleSummary = summary !== null && !quietSummary
  const quietCountOnly = quietSummary && summary.count > 1
  const quietSingle = quietSummary && summary.count === 1
  const sessions = row.sessions
  const hasChildren = sessions !== null
    && (sessions.length > 0 || row.truncatedSessions)
  const emptySessions = summary === null && row.emptySessions
  const multiline = visibleSummary || quietCountOnly || emptySessions
  const stateLabel = row.worktree.state !== 'ready' ? row.stateLabel : null
  const summaryLabel = summary !== null
    ? summary.label
    : row.emptySessions ? tr('No sessions') : null
  return {
    key: row.key,
    kind: 'worktree',
    isLeaf: sessions !== null && !hasChildren,
    icon: <WorktreeIcon />,
    menu: true,
    menuLabel: row.label,
    multiline,
    ariaLabel: joinAriaParts([row.label, stateLabel, summaryLabel]),
    title: (
      <span className="tree-node-main" title={row.worktree.path}>
        <span className="tree-node-line">
          <span className="tree-node-name" title={row.label}>{row.label}</span>
          {row.isPrimary ? (
            <span className="tree-primary-chip" title={tr('Primary checkout')}>
              {tr('Primary')}
            </span>
          ) : null}
          {row.worktree.state !== 'ready' ? (
            <Badge className="tree-state-badge shrink-0" status={row.stateTone} text={row.stateLabel} />
          ) : null}
          {quietSingle && summary !== null ? (
            <span
              className="tree-quiet-dot"
              data-tone="default"
              data-quiet-status=""
              role="img"
              aria-label={summary.label}
              title={summary.label}
            />
          ) : null}
        </span>
        {visibleSummary && summary !== null ? (
          <span
            className="tree-node-meta"
            data-tone={summary.tone}
            data-worktree-summary="visible"
            title={summary.label}
          >
            <span className="tree-meta-dot" data-tone={summary.tone} aria-hidden="true" />
            <span className="truncate">{summary.label}</span>
          </span>
        ) : null}
        {quietCountOnly && summary !== null ? (
          <span
            className="tree-node-meta"
            data-tone="default"
            data-worktree-summary="quiet"
            title={summary.label}
          >
            <span className="tree-meta-dot" data-tone="default" aria-hidden="true" />
            <span className="truncate">{tr('{count} sessions', { count: summary.count })}</span>
          </span>
        ) : null}
        {emptySessions ? (
          <span className="tree-node-meta" data-worktree-summary="empty">
            <span className="truncate">{tr('No sessions')}</span>
          </span>
        ) : null}
      </span>
    ),
    children: sessions === null || !hasChildren
      ? undefined
      : [
          ...sessions.map((sessionRow) => buildSessionNode(sessionRow)),
          ...(row.truncatedSessions ? [{
            key: truncatedSessionsKey(hostRow.host.id, repoRow.repo.id, row.worktree.id),
            kind: 'placeholder',
            title: (
              <span title={tr('Newer sessions are not shown.')} className="tree-empty-note">
                {tr('Showing oldest 1,000 sessions')}
              </span>
            ),
            isLeaf: true,
            selectable: false,
          }] : []),
        ],
  }
}

/** What the agent is doing, for a live session; null when there is nothing to add. */
function sessionActivityLabel(row: SessionRow): string | null {
  const activity = row.session.activity
  if (row.session.state !== 'live' || activity === undefined) return null
  switch (activity.state) {
    case 'working':
      if (activity.workingMode === 'monitoring') return tr('Monitoring background tasks')
      return activity.toolName === null
        ? tr('Working')
        : `${tr('Working')} · ${activity.toolName}`
    case 'waiting':
      return attentionReason(row.session)?.label ?? tr('Needs you')
    case 'idle':
      if (activity.outcome === 'failed') return tr('Finished with errors')
      if (activity.outcome === 'completed') return tr('Finished')
      return tr('Idle')
    default:
      return null
  }
}

function activityTone(activity: ActivitySummary): SessionStateTone {
  if (activity.state === 'working') return 'processing'
  if (activity.state === 'waiting') return 'warning'
  if (activity.outcome === 'failed') return 'error'
  if (activity.outcome === 'completed') return 'success'
  return 'default'
}

type SessionStatusPresentation = 'line' | 'quiet-dot' | 'none'

interface SessionStatusLine {
  label: string
  tone: SessionStateTone
  presentation: SessionStatusPresentation
  tooltip?: string
}

/**
 * One status per session. Active work (working, needs you, starting, errors)
 * keeps a clear dot + label; quiet stable states (stopped, finished, idle)
 * drop the text and leave a faint dot or only the accessible label.
 */
function sessionStatusLine(row: SessionRow): SessionStatusLine {
  const activity = row.session.activity
  const activityLabel = sessionActivityLabel(row)
  if (!isTerminalSessionState(row.session.state) && activity !== undefined && activityLabel !== null) {
    const tooltip = activity.message ?? activity.prompt ?? undefined
    const tone = activityTone(activity)
    let presentation: SessionStatusPresentation = 'line'
    if (activity.state === 'idle') {
      if (activity.outcome === 'failed') presentation = 'line'
      else if (activity.outcome === 'completed') presentation = 'quiet-dot'
      else presentation = 'none'
    }
    return {
      label: activityLabel,
      tone,
      presentation,
      ...(tooltip !== null && tooltip !== undefined ? { tooltip } : {}),
    }
  }
  if (row.session.state === 'exited' && row.stateTone === 'default') {
    return { label: row.stateLabel, tone: row.stateTone, presentation: 'quiet-dot' }
  }
  return { label: row.stateLabel, tone: row.stateTone, presentation: 'line' }
}

function buildSessionNode(row: SessionRow): TreeNode {
  const status = sessionStatusLine(row)
  const unread = row.session.state === 'live' && row.session.activity?.unread === true
  const multiline = status.presentation === 'line'
  return {
    key: row.key,
    kind: 'session',
    isLeaf: true,
    menu: true,
    menuLabel: row.label,
    multiline,
    ariaLabel: `${row.label}, ${status.label}`,
    icon: <HarnessAvatar harness={row.session.harness} size={20} />,
    title: (
      <span className="tree-node-main" title={`${row.label} — ${status.label}`}>
        <span className="tree-node-line">
          <span className={`tree-node-name${unread ? ' is-unread' : ''}`} title={row.label}>
            {row.label}
          </span>
          {status.presentation === 'quiet-dot' ? (
            <span
              className="tree-quiet-dot"
              data-tone={status.tone}
              data-quiet-status=""
              role="img"
              aria-label={status.label}
              title={status.label}
            />
          ) : null}
        </span>
        {multiline ? (
          <span
            className="tree-node-meta"
            data-tone={status.tone}
            data-session-status="line"
            title={status.tooltip ?? status.label}
          >
            <span className="tree-meta-dot" data-tone={status.tone} aria-hidden="true" />
            <span className="truncate">{status.label}</span>
          </span>
        ) : null}
      </span>
    ),
  }
}
