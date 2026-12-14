import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { buildHostRows, repoKey, worktreeKey, type WorktreeRow } from '@shared/workbench/tree-model'
import { buildWorkbenchTreeData } from './tree-view'
import type { TreeNode } from '@shared/ui'

const host: Host = {
  id: 'host_1',
  name: 'dev-wsl',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: 'dev',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/home/olive/atlas-console',
  name: 'atlas-console',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_primary',
  repoId: repo.id,
  kind: 'primary',
  path: '/home/olive/atlas-console',
  branch: 'main',
  baseRef: 'main',
  baseOid: 'abc123',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const liveSession: Session = {
  id: 'ses_live',
  worktreeId: worktree.id,
  title: 'Fix sidebar overflow',
  harness: 'claude',
  providerId: 'prov_1',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const stoppedSession: Session = {
  ...liveSession,
  id: 'ses_stopped',
  title: 'Review auth flow',
  state: 'exited',
  exitCode: 0,
}

const worktreeKeyValue = worktreeKey(host.id, repo.id, worktree.id)

function worktreeTree(sessions: Session[]): { row: WorktreeRow; node: TreeNode } {
  const hostRow = buildHostRows({
    hosts: [host],
    reposByHost: { [host.id]: [repo] },
    worktreesByRepo: { [repoKey(host.id, repo.id)]: [worktree] },
    truncatedByRepo: {},
    sessionsByWorktree: { [worktreeKeyValue]: sessions },
    truncatedByWorktree: {},
  })[0]
  const row = hostRow?.repos?.[0]?.worktrees?.[0]
  const node = buildWorkbenchTreeData(hostRow === undefined ? [] : [hostRow])[0]
    ?.children?.[0]?.children?.[0]
  if (row === undefined || node === undefined) throw new Error('missing worktree tree')
  return { row, node }
}

function renderTitle(node: TreeNode): string {
  return renderToStaticMarkup(createElement('div', null, node.title))
}

describe('workbench tree view', () => {
  it('renders a compact summary with session rows underneath', () => {
    const { node } = worktreeTree([stoppedSession, liveSession])
    const html = renderTitle(node)
    expect(html).toContain('2 sessions · 1 running')
    expect(node.isLeaf).toBe(false)
    expect(node.children).toHaveLength(2)

    const [first, second] = node.children ?? []
    expect(first?.selectable).not.toBe(false)
    expect(first?.isLeaf).toBe(true)
    expect(first?.menu).toBe(true)
    expect(first === undefined ? '' : renderTitle(first)).toContain('Review auth flow')
    expect(second === undefined ? '' : renderTitle(second)).toContain('Fix sidebar overflow')
  })

  it('shows one state line for a single session', () => {
    const { node } = worktreeTree([liveSession])
    const html = renderTitle(node)
    expect(html).toContain('Running')
    expect(html).not.toContain('1 sessions')
    expect(node.children).toHaveLength(1)
  })

  it('shows background monitoring instead of Finished while Claude tasks run', () => {
    const monitoringSession: Session = {
      ...liveSession,
      activity: {
        state: 'working',
        workingMode: 'monitoring',
        toolName: null,
        unread: false,
        outcome: 'completed',
        since: 1,
        source: 'hook',
        prompt: null,
        message: null,
        attentionKind: null,
        subagents: [],
      },
    }
    const { node } = worktreeTree([monitoringSession])
    const sessionNode = node.children?.[0]
    expect(sessionNode).toBeDefined()
    const html = renderTitle(sessionNode ?? node)
    expect(html).toContain('Monitoring background tasks')
    expect(html).not.toContain('Finished')
  })

  it('renders an empty worktree as a leaf with one No sessions line', () => {
    const { node } = worktreeTree([])
    const html = renderTitle(node)
    expect(html.match(/>No sessions</g)).toHaveLength(1)
    expect(node.isLeaf).toBe(true)
    expect(node.children).toBeUndefined()
  })
})
