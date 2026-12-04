import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Session, SessionState } from '../../types/session'
import type { Worktree } from '../../types/worktree'
import {
  activateTab,
  activateWorktree,
  activeTab,
  activeWorktree,
  bumpTabAttachRevision,
  centerActionForSelection,
  closeHostTabs,
  closeSessionTab,
  closeTab,
  closeRepoTabs,
  closeWorktreeTabs,
  createWorkspaceTabsState,
  findSessionTab,
  openSessionTab,
  relaunchSessionTab,
  setTabState,
  syncTabFromSession,
  type SessionSelection,
  type WorktreeSelection,
} from './workspace-tabs'

const host: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/repo',
  name: 'atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function worktree(id: string, branch: string): Worktree {
  return {
    id,
    repoId: repo.id,
    kind: 'managed',
    path: `/repo/${id}`,
    branch,
    baseRef: 'main',
    baseOid: 'abc',
    state: 'ready',
    locked: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

const main = worktree('wt_main', 'main')
const feature = worktree('wt_feature', 'feature/x')

function session(id: string, state: SessionState = 'live', title?: string): Session {
  return {
    id,
    worktreeId: main.id,
    title: title ?? `Session ${id}`,
    harness: 'claude',
    providerId: 'prv_1',
    state,
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

function sessionSelection(
  entry: Session,
  worktreeEntry: Worktree = main,
): SessionSelection {
  return { kind: 'session', host, repo, worktree: worktreeEntry, session: entry }
}

function worktreeSelection(entry: Worktree = main): WorktreeSelection {
  return { kind: 'worktree', host, repo, worktree: entry }
}

function open(
  state = createWorkspaceTabsState(),
  entry: Session,
  worktreeEntry: Worktree = main,
) {
  return openSessionTab(state, sessionSelection(entry, worktreeEntry))
}

describe('workspace tabs model', () => {
  it('opens a session tab and activates its worktree', () => {
    const a = session('ses_a')
    const state = open(createWorkspaceTabsState(), a)

    expect(state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_main')
    expect(activeWorktree(state)).toMatchObject({
      key: 'worktree:hst_1:repo_1:wt_main',
      activeTabKey: 'session:hst_1:repo_1:wt_main:ses_a',
      tabs: [{ sessionId: 'ses_a', title: 'Session ses_a', state: 'live' }],
    })
    expect(activeTab(state)?.sessionId).toBe('ses_a')
  })

  it('focuses an existing tab without duplicating or resetting live state', () => {
    const a = session('ses_a', 'starting')
    let state = open(createWorkspaceTabsState(), a)
    const tabKey = activeTab(state)?.key
    if (!tabKey) throw new Error('missing tab')

    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    state = setTabState(state, worktreeKeyValue, tabKey, 'live')
    state = open(state, session('ses_a', 'starting', 'Renamed session'))

    const worktree = activeWorktree(state)
    expect(worktree?.tabs).toHaveLength(1)
    expect(worktree?.tabs[0]).toMatchObject({
      title: 'Renamed session',
      state: 'live',
    })
    expect(worktree?.activeTabKey).toBe(tabKey)
  })

  it('keeps each worktree’s own tabs and remembered active tab', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_a2'))
    state = open(state, session('ses_b'), feature)

    expect(state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_feature')
    expect(activeTab(state)?.sessionId).toBe('ses_b')

    state = activateWorktree(state, worktreeSelection(main))
    expect(state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_main')
    expect(activeTab(state)?.sessionId).toBe('ses_a2')

    state = activateWorktree(state, worktreeSelection(feature))
    expect(activeTab(state)?.sessionId).toBe('ses_b')
  })

  it('creates an empty worktree entry when activating an unseen worktree', () => {
    const state = activateWorktree(createWorkspaceTabsState(), worktreeSelection(feature))
    const worktree = activeWorktree(state)

    expect(worktree).toMatchObject({
      key: 'worktree:hst_1:repo_1:wt_feature',
      tabs: [],
      activeTabKey: null,
    })
  })

  it('activates a specific tab and rejects unknown keys', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    const aKey = activeTab(state)?.key
    if (!aKey) throw new Error('missing tab')
    state = open(state, session('ses_b'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')

    const result = activateTab(state, worktreeKeyValue, aKey)
    expect(result).not.toBeNull()
    if (!result) throw new Error('missing activation')
    expect(result.selectedKey).toBe(aKey)
    expect(activeTab(result.state)?.sessionId).toBe('ses_a')

    expect(activateTab(state, worktreeKeyValue, 'session:nope')).toBeNull()
  })

  it('keeps the active tab when closing an inactive tab', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const aKey = `session:hst_1:repo_1:wt_main:ses_a`

    const result = closeTab(state, worktreeKeyValue, aKey)

    expect(result.activeClosed).toBe(false)
    expect(result.nextSelectionKey).toBeNull()
    expect(activeTab(result.state)?.sessionId).toBe('ses_b')
    expect(result.state.worktrees[worktreeKeyValue]?.tabs).toHaveLength(1)
  })

  it('falls back to the right neighbour, then the previous tab', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    state = open(state, session('ses_c'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')

    const bKey = `session:hst_1:repo_1:wt_main:ses_b`
    const activatedB = activateTab(state, worktreeKeyValue, bKey)
    if (!activatedB) throw new Error('missing b activation')
    const closeB = closeTab(activatedB.state, worktreeKeyValue, bKey)
    expect(closeB.activeClosed).toBe(true)
    expect(closeB.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_c')
    expect(activeTab(closeB.state)?.sessionId).toBe('ses_c')

    const cKey = `session:hst_1:repo_1:wt_main:ses_c`
    const closeC = closeTab(closeB.state, worktreeKeyValue, cKey)
    expect(closeC.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_a')
    expect(activeTab(closeC.state)?.sessionId).toBe('ses_a')
  })

  it('keeps an empty worktree and selects the worktree after the last tab', () => {
    const state = open(createWorkspaceTabsState(), session('ses_a'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const tabKey = activeTab(state)?.key
    if (!tabKey) throw new Error('missing tab')

    const result = closeTab(state, worktreeKeyValue, tabKey)

    expect(result.nextSelectionKey).toBe(worktreeKeyValue)
    expect(result.state.worktrees[worktreeKeyValue]).toMatchObject({
      tabs: [],
      activeTabKey: null,
    })
    expect(result.state.activeWorktreeKey).toBe(worktreeKeyValue)
    expect(activeTab(result.state)).toBeNull()
  })

  it('does not move the selection when closing an active tab elsewhere', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'), feature)
    const mainKey = 'worktree:hst_1:repo_1:wt_main'
    const tabKey = 'session:hst_1:repo_1:wt_main:ses_a'

    const result = closeTab(state, mainKey, tabKey)

    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBeNull()
    expect(result.state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_feature')
  })

  it('updates tab lifecycle state immutably', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const tabKey = activeTab(state)?.key
    if (!tabKey) throw new Error('missing tab')

    const updated = setTabState(state, worktreeKeyValue, tabKey, 'exited')
    expect(activeTab(updated)?.state).toBe('exited')
    expect(activeTab(state)?.state).toBe('live')
    expect(setTabState(updated, worktreeKeyValue, tabKey, 'exited')).toBe(updated)
  })

  it('maps only session and worktree selections to center actions', () => {
    expect(centerActionForSelection(null)).toBeNull()
    expect(centerActionForSelection({ kind: 'host', host })).toBeNull()
    expect(centerActionForSelection({ kind: 'repo', host, repo })).toBeNull()
    expect(centerActionForSelection(sessionSelection(session('ses_a')))?.kind)
      .toBe('open-session')
    expect(centerActionForSelection(worktreeSelection())?.kind)
      .toBe('activate-worktree')
  })
})

describe('session tab relaunch and removal', () => {
  it('finds a session tab by its namespaced selection', () => {
    const state = open(createWorkspaceTabsState(), session('ses_a'))
    expect(findSessionTab(state, sessionSelection(session('ses_a')))?.sessionId).toBe('ses_a')
    expect(findSessionTab(state, sessionSelection(session('ses_missing')))).toBeNull()
  })

  it('syncs a tab title and lifecycle state from a session snapshot', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a', 'live'))
    const renamed = session('ses_a', 'exited', 'Renamed session')

    const synced = syncTabFromSession(state, sessionSelection(renamed))
    expect(activeTab(synced)).toMatchObject({
      title: 'Renamed session',
      state: 'exited',
      attachRevision: 0,
    })

    expect(syncTabFromSession(synced, sessionSelection(renamed))).toBe(synced)
    expect(syncTabFromSession(state, sessionSelection(session('ses_missing')))).toBe(state)
  })

  it('bumps the attach revision only for an open tab', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))

    const bumped = bumpTabAttachRevision(state, sessionSelection(session('ses_a')))
    const tabs = bumped.worktrees['worktree:hst_1:repo_1:wt_main']?.tabs ?? []
    expect(tabs.find((tab) => tab.sessionId === 'ses_a')?.attachRevision).toBe(1)
    expect(tabs.find((tab) => tab.sessionId === 'ses_b')?.attachRevision).toBe(0)

    expect(bumpTabAttachRevision(state, sessionSelection(session('ses_missing')))).toBe(state)
  })

  it('opens a new relaunched tab at revision zero', () => {
    const state = relaunchSessionTab(
      createWorkspaceTabsState(),
      sessionSelection(session('ses_new', 'live')),
      { bumpAttach: true },
    )
    expect(activeTab(state)).toMatchObject({
      sessionId: 'ses_new',
      state: 'live',
      attachRevision: 0,
    })
  })

  it('remounts an existing tab only when relaunch returned a live session', () => {
    const state = open(createWorkspaceTabsState(), session('ses_a', 'exited'))

    const live = relaunchSessionTab(state, sessionSelection(session('ses_a', 'live')), {
      bumpAttach: true,
    })
    expect(activeTab(live)).toMatchObject({ state: 'live', attachRevision: 1 })

    const exited = relaunchSessionTab(state, sessionSelection(session('ses_a', 'exited')), {
      bumpAttach: true,
    })
    expect(activeTab(exited)?.attachRevision).toBe(0)

    const noBump = relaunchSessionTab(state, sessionSelection(session('ses_a', 'live')), {
      bumpAttach: false,
    })
    expect(activeTab(noBump)?.attachRevision).toBe(0)
  })

  it('closes a session tab and returns the neighbour for selection', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')

    const result = closeSessionTab(state, sessionSelection(session('ses_b')))
    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_a')
    expect(activeTab(result.state)?.sessionId).toBe('ses_a')

    expect(closeSessionTab(state, sessionSelection(session('ses_missing'))).state).toBe(state)
  })

  it('closes every tab in a removed worktree', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'), feature)
    const activeFeature = closeWorktreeTabs(state, host.id, repo.id, feature.id)
    expect(activeFeature.activeClosed).toBe(true)
    expect(activeFeature.nextSelectionKey).toBe('repo:hst_1:repo_1')
    expect(activeFeature.state.worktrees['worktree:hst_1:repo_1:wt_feature']).toBeUndefined()
    expect(activeFeature.state.activeWorktreeKey).toBeNull()

    const inactiveMain = closeWorktreeTabs(state, host.id, repo.id, main.id)
    expect(inactiveMain.activeClosed).toBe(false)
    expect(inactiveMain.nextSelectionKey).toBeNull()
    expect(inactiveMain.state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_feature')

    expect(closeWorktreeTabs(state, host.id, repo.id, 'wt_missing').state).toBe(state)
  })

  it('closes every tab belonging to a revoked host', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'), feature)

    expect(closeHostTabs(state, 'hst_other').state).toBe(state)

    const result = closeHostTabs(state, host.id)
    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBeNull()
    expect(result.state.activeWorktreeKey).toBeNull()
    expect(result.state.worktrees).toEqual({})
  })
})

describe('repository tab removal', () => {
  it('closes every tab for a removed repository and falls back to the host', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'), feature)
    expect(state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_feature')

    const result = closeRepoTabs(state, host.id, repo.id)
    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBe('host:hst_1')
    expect(result.state.activeWorktreeKey).toBeNull()
    expect(result.state.worktrees).toEqual({})

    expect(closeRepoTabs(state, host.id, 'repo_missing').state).toBe(state)
  })
})
