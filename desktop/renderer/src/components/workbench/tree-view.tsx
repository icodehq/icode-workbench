import { Badge, type TreeNode } from '../ui'
import {
  emptyHostKey,
  emptySessionsKey,
  emptyWorktreesKey,
  missingPrimaryKey,
  truncatedSessionsKey,
  truncatedWorktreesKey,
  type HostRow,
  type RepoRow,
  type SessionRow,
  type WorktreeRow,
} from './tree-model'
import { BranchIcon, ServerIcon, WorktreeIcon } from './icons'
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

function buildWorktreeNode(hostRow: HostRow, repoRow: RepoRow, row: WorktreeRow): TreeNode {
  return {
    key: row.key,
    isLeaf: false,
    icon: <WorktreeIcon />,
    menu: true,
    menuLabel: row.label,
    title: (
      <span className="flex min-w-0 items-center gap-2" title={row.worktree.path}>
        <span className="truncate">{row.label}</span>
        {row.isPrimary ? (
          <span className="shrink-0 text-[9.5px] font-medium tracking-[0.02em] text-muted">
            {tr('Primary')}
          </span>
        ) : null}
        {row.worktree.state !== 'ready' ? (
          <Badge className="shrink-0" status={row.stateTone} text={row.stateLabel} />
        ) : null}
      </span>
    ),
    children: row.sessions === null
      ? undefined
      : [
          ...(row.emptySessions
            ? [{
                key: emptySessionsKey(hostRow.host.id, repoRow.repo.id, row.worktree.id),
                title: <span className="text-[10.5px] text-muted">{tr('No sessions')}</span>,
                isLeaf: true,
                selectable: false,
              }]
            : row.sessions.map((sessionRow) => buildSessionNode(sessionRow))),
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

function harnessTone(harness: string): { background: string; letter: string; label: string } {
  switch (harness) {
    case 'claude': return { background: '#d97757', letter: 'C', label: 'Claude Code' }
    case 'codex': return { background: '#7a9dff', letter: 'X', label: 'Codex' }
    case 'opencode': return { background: '#9a86ff', letter: 'O', label: 'OpenCode' }
    case 'pi': return { background: '#62b89a', letter: 'P', label: 'Pi' }
    default: return { background: 'var(--ic-muted)', letter: (harness.charAt(0) || '?').toUpperCase(), label: harness }
  }
}

function HarnessAvatar({ harness }: { harness: string }) {
  const tone = harnessTone(harness)
  return (
    <span
      aria-hidden="true"
      className="grid h-6 w-6 shrink-0 place-items-center rounded-[7px] text-[10px] font-semibold text-white"
      style={{ background: tone.background }}
    >
      {tone.letter}
    </span>
  )
}

function buildSessionNode(row: SessionRow): TreeNode {
  const tone = harnessTone(row.session.harness)
  return {
    key: row.key,
    isLeaf: true,
    menu: true,
    menuLabel: row.label,
    title: (
      <span className="flex min-w-0 items-center gap-2" title={`${row.label} · ${tone.label}`}>
        <HarnessAvatar harness={row.session.harness} />
        <span className="flex min-w-0 flex-col gap-[1px]">
          <span className="truncate text-[13px] font-medium text-ink">{row.label}</span>
          <span className="truncate text-[11px] text-muted">
            {row.stateLabel} · {tone.label}
          </span>
        </span>
      </span>
    ),
  }
}
