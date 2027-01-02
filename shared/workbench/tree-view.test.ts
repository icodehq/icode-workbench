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

function worktreeTree(
  sessions: Session[],
  worktreeValue: Worktree = worktree,
): { row: WorktreeRow; node: TreeNode } {
  const sessionsKey = worktreeKey(host.id, repo.id, worktreeValue.id)
  const hostRow = buildHostRows({
    hosts: [host],
    reposByHost: { [host.id]: [repo] },
    worktreesByRepo: { [repoKey(host.id, repo.id)]: [worktreeValue] },
    truncatedByRepo: {},
    sessionsByWorktree: { [sessionsKey]: sessions },
    truncatedByWorktree: {},
  })[0]
  const row = hostRow?.repos?.[0]?.worktrees?.[0]
  const node = buildWorkbenchTreeData(hostRow === undefined ? [] : [hostRow])[0]
    ?.children?.[0]?.children?.[0]
  if (row === undefined || node === undefined) throw new Error('missing worktree tree')
  return { row, node }
}

function repoNodeFor(repoValue: Repo): TreeNode {
  const hostRow = buildHostRows({
    hosts: [host],
    reposByHost: { [host.id]: [repoValue] },
    worktreesByRepo: {},
    truncatedByRepo: {},
    sessionsByWorktree: {},
    truncatedByWorktree: {},
  })[0]
  const node = buildWorkbenchTreeData(hostRow === undefined ? [] : [hostRow])[0]?.children?.[0]
  if (node === undefined) throw new Error('missing repo node')
  return node
}

function renderTitle(node: TreeNode): string {
  return renderToStaticMarkup(createElement('div', null, node.title))
}

/** Visible text only: drop tags (and their attributes) from static markup. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/gu, ' ')
}

function withActivity(
  session: Session,
  activity: NonNullable<Session['activity']>,
): Session {
  return { ...session, activity }
}

describe('workbench tree view', () => {
  it('renders a compact summary with session rows underneath', () => {
    const { node } = worktreeTree([stoppedSession, liveSession])
    const html = renderTitle(node)
    expect(html).toContain('2 sessions · 1 running')
    expect(node.kind).toBe('worktree')
    expect(node.isLeaf).toBe(false)
    expect(node.children).toHaveLength(2)

    const [first, second] = node.children ?? []
    expect(first?.kind).toBe('session')
    expect(first?.selectable).not.toBe(false)
    expect(first?.isLeaf).toBe(true)
    expect(first?.menu).toBe(true)
    expect(first?.icon).toBeDefined()
    expect(first === undefined ? '' : renderTitle(first)).toContain('Review auth flow')
    expect(second === undefined ? '' : renderTitle(second)).toContain('Fix sidebar overflow')
  })

  it('keeps stopped and finished text quiet, leaving a weak dot and accessible name', () => {
    const finishedSession = withActivity(liveSession, {
      state: 'idle', toolName: null, unread: false, outcome: 'completed', since: 1,
      source: 'hook', prompt: null, message: null, attentionKind: null, subagents: [],
    })
    const { node } = worktreeTree([stoppedSession, finishedSession])
    const [stoppedNode, finishedNode] = node.children ?? []
    const stoppedHtml = renderTitle(stoppedNode ?? node)
    const finishedHtml = renderTitle(finishedNode ?? node)

    expect(stoppedHtml).toContain('data-quiet-status')
    expect(stoppedHtml).not.toContain('data-session-status="line"')
    expect(visibleText(stoppedHtml)).not.toContain('Stopped')
    expect(stoppedNode?.ariaLabel).toBe('Review auth flow, Stopped')

    expect(finishedHtml).toContain('data-quiet-status')
    expect(finishedHtml).not.toContain('data-session-status="line"')
    expect(visibleText(finishedHtml)).not.toContain('Finished')
    expect(finishedNode?.ariaLabel).toBe('Fix sidebar overflow, Finished')
  })

  it('keeps the quiet dot directly after a long session name and keeps the full name title', () => {
    const longTitle = 'A very long session title that must truncate inside the sidebar row'
    const longStopped = { ...stoppedSession, id: 'ses_long', title: longTitle }
    const { node } = worktreeTree([longStopped])
    const sessionNode = node.children?.[0]
    const html = renderTitle(sessionNode ?? node)
    expect(sessionNode?.ariaLabel).toBe(`${longTitle}, Stopped`)
    expect(html).toContain(`title="${longTitle}"`)
    expect(html).toContain(`>${longTitle}</span>`)
    // The dot is the next element right after the name, so flex layout keeps
    // it 6px from the name instead of pushing it to the row edge.
    expect(html).toContain(`>${longTitle}</span><span class="tree-quiet-dot"`)
    expect(html).not.toContain('data-session-status="line"')
  })

  it('drops the status line for a quiet stopped worktree and keeps a quiet dot', () => {
    const { node } = worktreeTree([stoppedSession])
    const html = renderTitle(node)
    expect(node.multiline).toBe(false)
    expect(html).toContain('data-quiet-status')
    expect(visibleText(html)).not.toContain('Stopped')
    expect(node.ariaLabel).toContain('Stopped')
  })

  it('shows one state line for a single running session', () => {
    const { node } = worktreeTree([liveSession])
    const html = renderTitle(node)
    expect(html).toContain('Running')
    expect(html).not.toContain('1 sessions')
    expect(node.children).toHaveLength(1)
    expect(node.kind).toBe('worktree')
    expect(node.icon).toBeDefined()
  })

  it('renders the primary chip as light metadata and anchors the repo row', () => {
    const repoNode = repoNodeFor(repo)
    expect(repoNode.kind).toBe('repo')
    expect(repoNode.icon).toBeDefined()
    expect(repoNode.ariaLabel).toBe('atlas-console, main')
    const repoHtml = renderTitle(repoNode)
    expect(repoHtml).toContain('atlas-console')
    expect(repoHtml).toContain('main')

    const { node } = worktreeTree([liveSession])
    const html = renderTitle(node)
    expect(html).toContain('tree-primary-chip')
    expect(html).toContain('>Primary<')
  })

  it('keeps repo branch and status badges in the accessible name', () => {
    const preparingUnavailable: Repo = {
      ...repo,
      id: 'repo_prep',
      name: 'atlas-console',
      defaultBranch: 'develop',
      available: false,
      preparation: { state: 'preparing', phase: 'clone', detail: '', attempts: 1 },
    }
    expect(repoNodeFor(preparingUnavailable).ariaLabel)
      .toBe('atlas-console, develop, Preparing, Unavailable')

    const failedPrep: Repo = {
      ...repo,
      id: 'repo_failed',
      name: 'sandbox',
      defaultBranch: 'sandbox',
      available: true,
      preparation: { state: 'failed', phase: 'clone', detail: '', attempts: 1 },
    }
    expect(repoNodeFor(failedPrep).ariaLabel).toBe('sandbox, Preparation failed')
  })

  it('keeps worktree state and empty-session info in the accessible name', () => {
    const creatingWorktree: Worktree = { ...worktree, id: 'wt_creating', state: 'creating' }
    const creating = worktreeTree([liveSession], creatingWorktree)
    expect(creating.node.ariaLabel).toBe('main, Creating, Running')

    const empty = worktreeTree([])
    expect(empty.node.ariaLabel).toBe('main, No sessions')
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
