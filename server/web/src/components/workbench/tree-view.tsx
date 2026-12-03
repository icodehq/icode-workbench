import { Badge, type TreeNode } from '../ui'
import {
  emptyHostKey,
  emptyWorktreesKey,
  missingPrimaryKey,
  truncatedWorktreesKey,
  type HostRow,
  type RepoRow,
  type WorktreeRow,
} from './tree-model'
import { BranchIcon, ServerIcon, WorktreeIcon } from './icons'

export function buildWorkbenchTreeData(rows: HostRow[]): TreeNode[] {
  return rows.map((row) => ({
    key: row.key,
    isLeaf: false,
    icon: <ServerIcon />,
    title: (
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">{row.host.name}</span>
        <Badge
          status={row.host.online ? 'success' : 'default'}
          text={row.host.online ? 'Online' : 'Offline'}
        />
      </span>
    ),
    children: row.repos === null
      ? undefined
      : row.repos.length === 0
        ? [{
            key: emptyHostKey(row.host.id),
            title: <span className="text-[10.5px] text-muted">No repositories</span>,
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
    title: (
      <span className="flex min-w-0 items-center gap-2" title={repoRow.repo.path}>
        <span className="truncate">{repoRow.primary}</span>
        {repoRow.secondary ? (
          <span className="min-w-0 truncate text-[11px] text-muted">{repoRow.secondary}</span>
        ) : null}
        {!repoRow.repo.available ? <Badge status="warning" text="Unavailable" /> : null}
      </span>
    ),
    children: repoRow.worktrees === null
      ? undefined
      : [
          ...(repoRow.missingPrimary ? [{
            key: missingPrimaryKey(hostRow.host.id, repoRow.repo.id),
            title: <span className="text-[10.5px] text-warning">Primary checkout not found</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
          ...(repoRow.emptyWorktrees
            ? [{
                key: emptyWorktreesKey(hostRow.host.id, repoRow.repo.id),
                title: <span className="text-[10.5px] text-muted">No worktrees</span>,
                isLeaf: true,
                selectable: false,
              }]
            : repoRow.worktrees.map((worktreeRow) => buildWorktreeNode(worktreeRow))),
          ...(repoRow.truncatedWorktrees ? [{
            key: truncatedWorktreesKey(hostRow.host.id, repoRow.repo.id),
            title: <span className="text-[10.5px] text-muted">Showing first 1,000 worktrees</span>,
            isLeaf: true,
            selectable: false,
          }] : []),
        ],
  }
}

function buildWorktreeNode(row: WorktreeRow): TreeNode {
  return {
    key: row.key,
    isLeaf: true,
    icon: <WorktreeIcon />,
    title: (
      <span className="flex min-w-0 items-center gap-2" title={row.worktree.path}>
        <span className="truncate">{row.label}</span>
        {row.isPrimary ? (
          <span className="shrink-0 text-[9.5px] font-medium tracking-[0.02em] text-muted">
            Primary
          </span>
        ) : null}
        {row.worktree.state !== 'ready' ? (
          <Badge className="shrink-0" status={row.stateTone} text={row.stateLabel} />
        ) : null}
      </span>
    ),
  }
}
