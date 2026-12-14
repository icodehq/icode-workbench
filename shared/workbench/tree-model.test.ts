import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import type { Session } from '@shared/client/types/session'
import {
  buildHostRows,
  emptyHostKey,
  emptySessionsKey,
  emptyWorktreesKey,
  hostKey,
  mergeFleetSessions,
  parseWorkbenchKey,
  repoKey,
  repoPrimaryLabel,
  repoSecondaryLabel,
  resolveSelection,
  selectionKey,
  sessionKey,
  isTerminalSessionState,
  sessionActionAvailability,
  sessionPrimaryLabel,
  sessionStateDetail,
  sessionStateLabel,
  sessionStateTone,
  worktreeBranchLabel,
  worktreeKey,
  worktreeKindLabel,
  worktreePrimaryLabel,
  worktreeSessionSummary,
  worktreeStateLabel,
  worktreeStateTone,
  type WorkbenchData,
} from '@shared/workbench/tree-model'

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

const otherHost: Host = {
  ...host,
  id: 'host_2',
  name: 'build-box',
  online: false,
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

const primaryWorktree: Worktree = {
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

const managedWorktree: Worktree = {
  ...primaryWorktree,
  id: 'wt_managed',
  kind: 'managed',
  path: '/home/olive/atlas-worktrees/feature-search',
  branch: 'feature/search',
}

const liveSession: Session = {
  id: 'ses_live',
  worktreeId: primaryWorktree.id,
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

const failedSession: Session = {
  ...liveSession,
  id: 'ses_failed',
  title: 'Fix flaky test',
  state: 'failed',
  exitCode: 1,
}

const startingSession: Session = {
  ...liveSession,
  id: 'ses_starting',
  title: 'Start review',
  state: 'starting',
}

function waitingSession(kind: 'permission' | 'question'): Session {
  return {
    ...liveSession,
    id: `ses_waiting_${kind}`,
    title: `Waiting for ${kind}`,
    activity: {
      state: 'waiting',
      toolName: null,
      unread: false,
      outcome: null,
      since: Date.parse(liveSession.updatedAt),
      source: 'hook',
      prompt: null,
      message: null,
      attentionKind: kind,
      subagents: [],
    },
  }
}

const repoKeyValue = repoKey(host.id, repo.id)
const primaryWorktreeKey = worktreeKey(host.id, repo.id, primaryWorktree.id)

function data(overrides: Partial<WorkbenchData> = {}): WorkbenchData {
  return {
    hosts: [host],
    reposByHost: { [host.id]: [repo] },
    worktreesByRepo: { [repoKeyValue]: [managedWorktree, primaryWorktree] },
    truncatedByRepo: {},
    sessionsByWorktree: {},
    truncatedByWorktree: {},
    ...overrides,
  }
}

describe('workbench tree model', () => {
  it('round-trips namespaced keys', () => {
    expect(parseWorkbenchKey(hostKey('host_1'))).toEqual({ kind: 'host', hostId: 'host_1' })
    expect(parseWorkbenchKey(repoKey('host_1', 'repo_1'))).toEqual({
      kind: 'repo',
      hostId: 'host_1',
      repoId: 'repo_1',
    })
    expect(parseWorkbenchKey(worktreeKey('host_1', 'repo_1', 'wt_1'))).toEqual({
      kind: 'worktree',
      hostId: 'host_1',
      repoId: 'repo_1',
      worktreeId: 'wt_1',
    })
    expect(parseWorkbenchKey(sessionKey('host_1', 'repo_1', 'wt_1', 'ses_1'))).toEqual({
      kind: 'session',
      hostId: 'host_1',
      repoId: 'repo_1',
      worktreeId: 'wt_1',
      sessionId: 'ses_1',
    })
    expect(parseWorkbenchKey(emptyHostKey('host_1'))).toEqual({
      kind: 'empty-host',
      hostId: 'host_1',
    })
    expect(parseWorkbenchKey(emptyWorktreesKey('host_1', 'repo_1'))).toEqual({
      kind: 'empty-worktrees',
      hostId: 'host_1',
      repoId: 'repo_1',
    })
    expect(parseWorkbenchKey(emptySessionsKey('host_1', 'repo_1', 'wt_1'))).toEqual({
      kind: 'empty-sessions',
      hostId: 'host_1',
      repoId: 'repo_1',
      worktreeId: 'wt_1',
    })
    expect(parseWorkbenchKey('worktree:one')).toBeNull()
    expect(parseWorkbenchKey('session:one')).toBeNull()
    expect(parseWorkbenchKey('repo:one')).toBeNull()
  })

  it('resolves host, repo, worktree, and session selections', () => {
    expect(resolveSelection(hostKey(host.id), data())).toEqual({ kind: 'host', host })

    const repoSelection = { kind: 'repo' as const, host, repo }
    expect(selectionKey(repoSelection)).toBe(repoKey(host.id, repo.id))
    expect(resolveSelection(selectionKey(repoSelection), data())).toEqual(repoSelection)

    const worktreeSelection = {
      kind: 'worktree' as const,
      host,
      repo,
      worktree: primaryWorktree,
    }
    expect(selectionKey(worktreeSelection)).toBe(worktreeKey(host.id, repo.id, primaryWorktree.id))
    expect(resolveSelection(selectionKey(worktreeSelection), data())).toEqual(worktreeSelection)

    const sessionData = data({
      sessionsByWorktree: { [primaryWorktreeKey]: [liveSession] },
    })
    const sessionSelection = {
      kind: 'session' as const,
      host,
      repo,
      worktree: primaryWorktree,
      session: liveSession,
    }
    expect(selectionKey(sessionSelection)).toBe(
      sessionKey(host.id, repo.id, primaryWorktree.id, liveSession.id),
    )
    expect(resolveSelection(selectionKey(sessionSelection), sessionData)).toEqual(sessionSelection)
    expect(resolveSelection(worktreeKey(host.id, repo.id, 'wt_missing'), data())).toBeNull()
  })

  it('distinguishes unloaded and empty repo lists', () => {
    const unloaded = buildHostRows(data({
      hosts: [host, otherHost],
      reposByHost: {},
      worktreesByRepo: {},
    }))
    expect(unloaded[0]).toMatchObject({ emptyRepos: false, repos: null })
    expect(unloaded[1]).toMatchObject({ emptyRepos: false, repos: null })

    const empty = buildHostRows(data({ reposByHost: { [host.id]: [] } }))
    expect(empty[0]).toMatchObject({ emptyRepos: true, repos: [] })
  })

  it('sorts the primary worktree first and marks it by kind', () => {
    const rows = buildHostRows(data())
    const repoRow = rows[0]?.repos?.[0]
    expect(repoRow?.worktrees?.map((row) => row.worktree.id)).toEqual(['wt_primary', 'wt_managed'])
    expect(repoRow?.worktrees?.[0]).toMatchObject({ isPrimary: true, label: 'main' })
    expect(repoRow?.worktrees?.[1]).toMatchObject({ isPrimary: false, label: 'feature/search' })
    expect(repoRow).toMatchObject({ missingPrimary: false, emptyWorktrees: false, truncatedWorktrees: false })
  })

  it('marks missing and empty worktree lists', () => {
    const empty = buildHostRows(data({
      worktreesByRepo: { [repoKeyValue]: [] },
    }))[0]?.repos?.[0]
    expect(empty).toMatchObject({ emptyWorktrees: true, missingPrimary: false })
    expect(empty?.worktrees).toEqual([])

    const missing = buildHostRows(data({
      worktreesByRepo: { [repoKeyValue]: [managedWorktree] },
    }))[0]?.repos?.[0]
    expect(missing?.missingPrimary).toBe(true)

    const truncated = buildHostRows(data({
      worktreesByRepo: { [repoKeyValue]: [managedWorktree] },
      truncatedByRepo: { [repoKeyValue]: true },
    }))[0]?.repos?.[0]
    expect(truncated).toMatchObject({ missingPrimary: false, truncatedWorktrees: true })
  })

  it('nests sessions under worktrees in server order', () => {
    const rows = buildHostRows(data({
      sessionsByWorktree: { [primaryWorktreeKey]: [stoppedSession, liveSession] },
    }))
    const primaryRow = rows[0]?.repos?.[0]?.worktrees?.[0]
    expect(primaryRow?.sessions?.map((row) => row.session.id)).toEqual(['ses_stopped', 'ses_live'])
    expect(primaryRow?.sessions?.[0]).toMatchObject({
      label: 'Review auth flow',
      stateLabel: 'Stopped',
      stateTone: 'default',
    })
    expect(primaryRow).toMatchObject({ emptySessions: false, truncatedSessions: false })
    expect(primaryRow?.sessionSummary).toMatchObject({
      count: 2,
      label: '2 sessions · 1 running',
      tone: 'success',
      attention: false,
    })
  })

  it('marks empty and truncated session lists', () => {
    const empty = buildHostRows(data({
      sessionsByWorktree: { [primaryWorktreeKey]: [] },
    }))[0]?.repos?.[0]?.worktrees?.[0]
    expect(empty).toMatchObject({ emptySessions: true, truncatedSessions: false })
    expect(empty?.sessions).toEqual([])
    expect(empty?.sessionSummary).toBeNull()

    const truncated = buildHostRows(data({
      sessionsByWorktree: { [primaryWorktreeKey]: [liveSession] },
      truncatedByWorktree: { [primaryWorktreeKey]: true },
    }))[0]?.repos?.[0]?.worktrees?.[0]
    expect(truncated).toMatchObject({ emptySessions: false, truncatedSessions: true })
    expect(truncated?.sessionSummary).toMatchObject({
      count: 1,
      label: 'Running',
      tone: 'success',
    })
  })

  it('summarizes zero, one, and many sessions by priority', () => {
    expect(worktreeSessionSummary([])).toBeNull()
    expect(worktreeSessionSummary([liveSession])).toEqual({
      count: 1,
      label: 'Running',
      tone: 'success',
      attention: false,
    })
    expect(worktreeSessionSummary([{ ...liveSession, state: 'starting' }])).toMatchObject({
      count: 1,
      label: 'Starting',
      tone: 'processing',
    })
    expect(worktreeSessionSummary([stoppedSession])).toMatchObject({
      count: 1,
      label: 'Stopped',
      tone: 'default',
      attention: false,
    })

    const permission = worktreeSessionSummary([waitingSession('permission')])
    expect(permission).toMatchObject({
      count: 1,
      label: 'Needs permission',
      tone: 'warning',
      attention: true,
    })

    expect(worktreeSessionSummary([
      stoppedSession,
      waitingSession('permission'),
      failedSession,
    ])).toMatchObject({
      count: 3,
      label: '3 sessions · 2 need you',
      tone: 'error',
      attention: true,
    })

    expect(worktreeSessionSummary([liveSession, startingSession, stoppedSession])).toMatchObject({
      count: 3,
      label: '3 sessions · 2 running',
      tone: 'success',
      attention: false,
    })

    expect(worktreeSessionSummary([
      { ...failedSession, attentionAcked: true },
      stoppedSession,
      { ...stoppedSession, id: 'ses_stopped_2' },
    ])).toMatchObject({
      count: 3,
      label: '3 sessions · 1 failed',
      tone: 'error',
      attention: false,
    })

    expect(worktreeSessionSummary([
      { ...liveSession, state: 'unavailable', error: null },
      stoppedSession,
    ])).toMatchObject({
      count: 2,
      label: '2 sessions · 1 unavailable',
      tone: 'warning',
      attention: false,
    })

    expect(worktreeSessionSummary([
      stoppedSession,
      { ...stoppedSession, id: 'ses_stopped_2' },
    ])).toMatchObject({
      count: 2,
      label: '2 sessions · Stopped',
      tone: 'default',
      attention: false,
    })
  })

  it('fills unloaded worktrees from the fleet session list', () => {
    const managedKey = worktreeKey(host.id, repo.id, managedWorktree.id)
    const merged = mergeFleetSessions(data(), {
      [host.id]: [liveSession],
    })
    expect(merged.sessionsByWorktree[primaryWorktreeKey]).toEqual([liveSession])
    expect(merged.sessionsByWorktree[managedKey]).toEqual([])

    const loadedSession: Session = { ...liveSession, id: 'ses_loaded', title: 'Loaded list' }
    const authoritative = mergeFleetSessions(data({
      sessionsByWorktree: { [primaryWorktreeKey]: [loadedSession] },
    }), { [host.id]: [liveSession] })
    expect(authoritative.sessionsByWorktree[primaryWorktreeKey]).toEqual([loadedSession])

    const noFleet = mergeFleetSessions(data(), {})
    expect(noFleet.sessionsByWorktree).toEqual({})
  })

  it('ignores fleet sessions for worktrees outside the loaded rows', () => {
    const merged = mergeFleetSessions(data(), {
      [host.id]: [{ ...liveSession, id: 'ses_unknown', worktreeId: 'wt_unknown' }],
    })
    expect(Object.keys(merged.sessionsByWorktree).sort()).toEqual([
      primaryWorktreeKey,
      worktreeKey(host.id, repo.id, managedWorktree.id),
    ].sort())
    expect(Object.values(merged.sessionsByWorktree).flat().map((session) => session.id))
      .not.toContain('ses_unknown')
  })

  it('applies stored order per scope and keeps the primary worktree first', () => {
    const otherRepo: Repo = { ...repo, id: 'repo_2', path: '/home/olive/other', name: 'other' }
    const otherWorktree: Worktree = {
      ...managedWorktree,
      id: 'wt_other',
      path: '/home/olive/atlas-worktrees/other',
      branch: 'feature/other',
    }
    const sessionData = data({
      hosts: [host, otherHost],
      reposByHost: { [host.id]: [repo, otherRepo] },
      worktreesByRepo: {
        [repoKeyValue]: [managedWorktree, otherWorktree, primaryWorktree],
      },
      sessionsByWorktree: { [primaryWorktreeKey]: [liveSession, stoppedSession] },
    })
    const rows = buildHostRows(sessionData, {
      hosts: [otherHost.id, host.id],
      projects: { [host.id]: [otherRepo.id, repo.id] },
      worktrees: { [repoKeyValue]: [otherWorktree.id, managedWorktree.id] },
      sessions: { [primaryWorktreeKey]: [stoppedSession.id, liveSession.id] },
    })
    expect(rows.map((row) => row.host.id)).toEqual([otherHost.id, host.id])
    expect(rows[1]?.repos?.map((row) => row.repo.id)).toEqual([otherRepo.id, repo.id])

    const worktrees = rows[1]?.repos?.[1]?.worktrees
    expect(worktrees?.map((row) => row.worktree.id)).toEqual([
      primaryWorktree.id,
      otherWorktree.id,
      managedWorktree.id,
    ])
    expect(worktrees?.[0]?.sessions?.map((row) => row.session.id)).toEqual([
      stoppedSession.id,
      liveSession.id,
    ])
  })

  it('appends rows missing from the stored order in natural order', () => {
    const rows = buildHostRows(data({
      hosts: [host, otherHost],
      reposByHost: {},
      worktreesByRepo: {},
    }), {
      hosts: [otherHost.id],
      projects: {},
      worktrees: {},
      sessions: {},
    })
    expect(rows.map((row) => row.host.id)).toEqual([otherHost.id, host.id])
  })

  it('uses readable labels and state tones', () => {
    expect(repoPrimaryLabel(repo)).toBe('atlas-console')
    expect(repoSecondaryLabel(repo)).toBe('main')
    expect(repoPrimaryLabel({ ...repo, name: '' })).toBe('main')
    expect(repoPrimaryLabel({ ...repo, defaultBranch: '' })).toBe('atlas-console')
    expect(repoSecondaryLabel({ ...repo, defaultBranch: 'atlas-console' })).toBe('')

    expect(worktreePrimaryLabel(primaryWorktree)).toBe('main')
    expect(worktreePrimaryLabel({ ...managedWorktree, branch: '' })).toBe('feature-search')
    expect(worktreePrimaryLabel({ ...managedWorktree, branch: '', path: '' })).toBe('Detached worktree')
    expect(worktreeBranchLabel({ ...managedWorktree, branch: '' })).toBe('Detached')
    expect(worktreeKindLabel(primaryWorktree)).toBe('Primary checkout')
    expect(worktreeKindLabel(managedWorktree)).toBe('Managed worktree')
    expect(worktreeStateLabel('ready')).toBe('Ready')
    expect(worktreeStateLabel('mystery')).toBe('Mystery')
    expect(worktreeStateTone('ready')).toBe('success')
    expect(worktreeStateTone('creating')).toBe('processing')
    expect(worktreeStateTone('missing')).toBe('warning')
    expect(worktreeStateTone('mystery')).toBe('warning')

    expect(sessionPrimaryLabel(liveSession)).toBe('Fix sidebar overflow')
    expect(sessionPrimaryLabel({ ...liveSession, title: '' })).toBe('Session')
    expect(sessionStateLabel('starting')).toBe('Starting')
    expect(sessionStateLabel('live')).toBe('Running')
    expect(sessionStateLabel('exited')).toBe('Stopped')
    expect(sessionStateLabel('failed')).toBe('Failed')
    expect(sessionStateLabel('unavailable')).toBe('Unavailable')
    expect(sessionStateLabel('mystery')).toBe('Mystery')
    expect(sessionStateDetail({
      ...liveSession, state: 'exited', exitCode: 2, exitRequested: false,
    })).toBe('Stopped (exit 2)')
    expect(sessionStateDetail({
      ...liveSession, state: 'exited', exitCode: 129, exitRequested: false,
    })).toBe('Stopped')
    expect(sessionStateDetail({
      ...liveSession, state: 'exited', exitCode: 2, exitRequested: true,
    })).toBe('Stopped')
    expect(sessionStateDetail({
      ...liveSession, state: 'exited', exitCode: 0,
    })).toBe('Stopped')
    expect(sessionStateDetail({
      ...liveSession,
      state: 'unavailable',
      error: { code: 'host_restarted', message: 'host restarted' },
    })).toBe('Host restarted · Resumable')
    expect(sessionStateDetail({
      ...liveSession,
      state: 'unavailable',
      resumeAvailable: false,
      error: { code: 'host_restarted', message: 'host restarted' },
    })).toBe('Host restarted')
    expect(sessionStateDetail({
      ...liveSession,
      state: 'unavailable',
      error: null,
    })).toBe('Unavailable · Resumable')
    expect(sessionStateTone('starting')).toBe('processing')
    expect(sessionStateTone('live')).toBe('success')
    expect(sessionStateTone('exited')).toBe('default')
    expect(sessionStateTone('failed')).toBe('error')
    expect(sessionStateTone('unavailable')).toBe('warning')
    expect(sessionStateTone('mystery')).toBe('warning')
  })
})

describe('session action availability', () => {
  it('classifies terminal states', () => {
    expect(isTerminalSessionState('starting')).toBe(false)
    expect(isTerminalSessionState('live')).toBe(false)
    expect(isTerminalSessionState('exited')).toBe(true)
    expect(isTerminalSessionState('failed')).toBe(true)
    expect(isTerminalSessionState('unavailable')).toBe(true)
  })

  it('offers nothing while a session is starting', () => {
    const session: Session = { ...liveSession, state: 'starting' }
    expect(sessionActionAvailability(session, { isAdmin: true })).toEqual({
      stop: false,
      resume: false,
      restart: false,
      remove: false,
    })
  })

  it('offers only stop while a session is live', () => {
    expect(sessionActionAvailability(liveSession, { isAdmin: false })).toEqual({
      stop: true,
      resume: false,
      restart: false,
      remove: false,
    })
  })

  it('offers resume, restart, and remove on a resumable terminal session', () => {
    expect(sessionActionAvailability(stoppedSession, { isAdmin: false })).toEqual({
      stop: false,
      resume: true,
      restart: true,
      remove: true,
    })
  })

  it('hides resume when the harness cannot resume', () => {
    const session: Session = { ...stoppedSession, resumeAvailable: false }
    expect(sessionActionAvailability(session, { isAdmin: false })).toEqual({
      stop: false,
      resume: false,
      restart: true,
      remove: true,
    })
  })

  it('treats failed and unavailable sessions as terminal', () => {
    for (const state of ['failed', 'unavailable'] as const) {
      expect(sessionActionAvailability({ ...stoppedSession, state }, { isAdmin: true }))
        .toEqual({ stop: false, resume: true, restart: true, remove: true })
    }
  })

  it('gates unattended resume and restart to admins', () => {
    const session: Session = { ...stoppedSession, approvalMode: 'unattended' }
    expect(sessionActionAvailability(session, { isAdmin: false })).toEqual({
      stop: false,
      resume: false,
      restart: false,
      remove: true,
    })
    expect(sessionActionAvailability(session, { isAdmin: true })).toEqual({
      stop: false,
      resume: true,
      restart: true,
      remove: true,
    })
  })
})
