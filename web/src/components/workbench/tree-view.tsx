import { Badge, type TreeNode } from '../ui'
import {
  emptyHostKey,
  emptyWorktreesKey,
  missingPrimaryKey,
  truncatedSessionsKey,
  truncatedWorktreesKey,
  type HostRow,
  type RepoRow,
  type SessionRow,
  type SessionStateTone,
  type WorktreeRow,
} from './tree-model'
import { BranchIcon, ServerIcon, WorktreeIcon } from './icons'
import { HarnessAvatar } from './harness-avatar'
import { translate as tr } from '../../i18n'

export function buildWorkbenchTreeData(rows: HostRow[]): TreeNode[] {
  return rows.map((row) => ({
    key: row.key,
    isLeaf: false,
    icon: <ServerIcon />,
    menu: true,
    menuLabel: row.host.name,
    title: (
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">{row.host.name}</span>
        <Badge
          status={row.host.online ? 'success' : 'default'}
          text={row.host.online ? tr('Online') : tr('Offline')}
        />
      </span>
    ),
    children: row.repos === null
      ? undefined
      : row.repos.length === 0
        ? [{
            key: emptyHostKey(row.host.id),
            title: <span className="text-[10.5px] text-muted">{tr('No repositories')}</span>,
            isLeaf: true,
            selectable: false,
          }]
        : row.repos.map((repoRow) => buildRepoNode(row, repoRow)),
  }))
}

function buildRepoNode(hostRow: HostRow, repoRow: RepoRow): TreeNode {
  return {
    key: repoRow.key,
    isLeaf: false,
    icon: <BranchIcon />,
    menu: true,
    menuLabel: repoRow.primary,
    title: (
      <span className="flex min-w-0 items-center gap-2" title={repoRow.repo.path}>
        <span className="truncate">{repoRow.primary}</span>
        {repoRow.secondary ? (
          <span className="min-w-0 truncate text-[11px] text-muted">{repoRow.secondary}</span>
        ) : null}
        {repoRow.repo.preparation?.state === 'preparing'
          ? <Badge status="processing" text={tr('Preparing')} />
          : null}
        {repoRow.repo.preparation?.state === 'failed'
          ? <Badge status="error" text={tr('Preparation failed')} />
          : null}
        {!repoRow.repo.available ? <Badge status="warning" text={tr('Unavailable')} /> : null}
      </span>
    ),
    children: repoRow.worktrees === null
      ? undefined
      : [
          ...(repoRow.missingPrimary ? [{
            key: missingPrimaryKey(hostRow.host.id, repoRow.repo.id),
            title: <span className="text-[10.5px] text-warning">{tr('Primary checkout not found')}</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
          ...(repoRow.emptyWorktrees
            ? [{
                key: emptyWorktreesKey(hostRow.host.id, repoRow.repo.id),
                title: <span className="text-[10.5px] text-muted">{tr('No worktrees')}</span>,
                isLeaf: true,
                selectable: false,
              }]
            : repoRow.worktrees.map((worktreeRow) => buildWorktreeNode(hostRow, repoRow, worktreeRow))),
          ...(repoRow.truncatedWorktrees ? [{
            key: truncatedWorktreesKey(hostRow.host.id, repoRow.repo.id),
            title: <span className="text-[10.5px] text-muted">{tr('Showing first 1,000 worktrees')}</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
        ],
  }
}

function summaryToneClass(tone: SessionStateTone): string {
  if (tone === 'error') return 'text-danger'
  if (tone === 'warning' || tone === 'processing') return 'text-warning'
  if (tone === 'success') return 'text-success'
  return 'text-muted'
}

function summaryDotClass(tone: SessionStateTone): string {
  if (tone === 'error') return 'bg-danger'
  if (tone === 'warning') return 'bg-warning'
  if (tone === 'processing') return 'bg-warning animate-pulse motion-reduce:animate-none'
  if (tone === 'success') return 'bg-success'
  return 'bg-muted'
}

function buildWorktreeNode(hostRow: HostRow, repoRow: RepoRow, row: WorktreeRow): TreeNode {
  const summary = row.sessionSummary
  const summaryTone: SessionStateTone = summary?.tone ?? 'default'
  const summaryLabel = summary?.label ?? (row.emptySessions ? tr('No sessions') : '')
  const sessions = row.sessions
  const hasChildren = sessions !== null
    && (sessions.length > 0 || row.truncatedSessions)
  return {
    key: row.key,
    isLeaf: sessions !== null && !hasChildren,
    icon: <WorktreeIcon />,
    menu: true,
    menuLabel: row.label,
    title: (
      <span className="flex min-w-0 flex-col gap-[1px]" title={row.worktree.path}>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{row.label}</span>
          {row.isPrimary ? (
            <span className="shrink-0 rounded-[4px] border border-line px-1 py-px font-mono text-[9px] uppercase tracking-[0.06em] text-muted">
              {tr('Primary')}
            </span>
          ) : null}
          {row.worktree.state !== 'ready' ? (
            <Badge className="shrink-0" status={row.stateTone} text={row.stateLabel} />
          ) : null}
        </span>
        {summaryLabel ? (
          <span
            className={`flex min-w-0 items-center gap-1.5 text-[11px] ${summaryToneClass(summaryTone)}`}
            title={summaryLabel}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${summaryDotClass(summaryTone)}`}
            />
            <span className="truncate">{summaryLabel}</span>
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
            title: (
              <span title={tr('Newer sessions are not shown.')} className="text-[10.5px] text-muted">
                {tr('Showing oldest 1,000 sessions')}
              </span>
            ),
            isLeaf: true,
            selectable: false,
          }] : []),
        ],
  }
}

function buildSessionNode(row: SessionRow): TreeNode {
  return {
    key: row.key,
    isLeaf: true,
    menu: true,
    menuLabel: row.label,
    title: (
      <span className="flex min-w-0 items-center gap-2" title={row.label}>
        <HarnessAvatar harness={row.session.harness} size={18} />
        <span className="truncate">{row.label}</span>
        <Badge className="shrink-0" status={row.stateTone} text={row.stateLabel} />
      </span>
    ),
  }
}
