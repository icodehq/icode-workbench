import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session, SessionState } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import {
  activateTab,
  activateWorktree,
  activeTab,
  activeWorktree,
  applySessionSnapshot,
  bumpTabAttachRevision,
  centerActionForSelection,
  closeHostTabs,
  closeFilePaths,
  closeSessionTab,
  closeSessionTabByIdentity,
  closeTab,
  closeTabs,
  closeRepoTabs,
  closeWorktreeTabs,
  createWorkspaceTabsState,
  diffTabKey,
  fileTabKey,
  findSessionTab,
  openDiffTab,
  openFileTab,
  openReviewTab,
  openSessionTab,
  relaunchSessionTab,
  renameFilePaths,
  reorderTab,
  restoreFileTabs,
  reviewTabKey,
  setTabState,
  syncTabFromSession,
  type FileWorkspaceTab,
  type RestorableFileTabs,
  type SessionSelection,
  type SessionTabIdentity,
  type SessionWorkspaceTab,
  type WorkspaceTabsState,
  type WorktreeSelection,
} from '@shared/workbench/workspace-tabs'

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

function sessionTab(state: WorkspaceTabsState): SessionWorkspaceTab | null {
  const tab = activeTab(state)
  return tab?.kind === 'session' ? tab : null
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
    expect(sessionTab(state)?.sessionId).toBe('ses_a')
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
    expect(sessionTab(state)?.sessionId).toBe('ses_b')

    state = activateWorktree(state, worktreeSelection(main))
    expect(state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_main')
    expect(sessionTab(state)?.sessionId).toBe('ses_a2')

    state = activateWorktree(state, worktreeSelection(feature))
    expect(sessionTab(state)?.sessionId).toBe('ses_b')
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
    expect(sessionTab(result.state)?.sessionId).toBe('ses_a')

    expect(activateTab(state, worktreeKeyValue, 'session:nope')).toBeNull()
  })

  it('reorders tabs without changing the active tab', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    state = open(state, session('ses_c'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const aKey = `session:hst_1:repo_1:wt_main:ses_a`
    const cKey = `session:hst_1:repo_1:wt_main:ses_c`

    const reordered = reorderTab(state, worktreeKeyValue, aKey, 2)
    const worktree = reordered.worktrees[worktreeKeyValue]
    expect(worktree?.tabs.map((tab) => tab.kind === 'session' ? tab.sessionId : tab.key))
      .toEqual(['ses_b', 'ses_c', 'ses_a'])
    expect(worktree?.activeTabKey).toBe(cKey)
  })

  it('clamps a reorder target and ignores unknown tabs', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const aKey = `session:hst_1:repo_1:wt_main:ses_a`

    const clamped = reorderTab(state, worktreeKeyValue, aKey, 99)
    expect(clamped.worktrees[worktreeKeyValue]?.tabs.map((tab) =>
      tab.kind === 'session' ? tab.sessionId : tab.key))
      .toEqual(['ses_b', 'ses_a'])
    expect(reorderTab(state, worktreeKeyValue, 'session:nope', 0)).toBe(state)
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
    expect(sessionTab(result.state)?.sessionId).toBe('ses_b')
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
    expect(sessionTab(closeB.state)?.sessionId).toBe('ses_c')

    const cKey = `session:hst_1:repo_1:wt_main:ses_c`
    const closeC = closeTab(closeB.state, worktreeKeyValue, cKey)
    expect(closeC.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_a')
    expect(sessionTab(closeC.state)?.sessionId).toBe('ses_a')
  })

  it('closes a batch around the active tab with a preferred fallback', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    state = open(state, session('ses_c'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')
    const aKey = 'session:hst_1:repo_1:wt_main:ses_a'
    const bKey = 'session:hst_1:repo_1:wt_main:ses_b'
    const activatedB = activateTab(state, worktreeKeyValue, bKey)
    if (!activatedB) throw new Error('missing b activation')

    const removed = closeTabs(
      activatedB.state,
      worktreeKeyValue,
      ['session:hst_1:repo_1:wt_main:ses_a', 'session:hst_1:repo_1:wt_main:ses_c'],
      { activeTabKey: bKey },
    )
    expect(removed.activeClosed).toBe(false)
    expect(removed.nextSelectionKey).toBeNull()
    expect(removed.state.worktrees[worktreeKeyValue]?.tabs.map((tab) => tab.key))
      .toEqual([bKey])

    const activeRemoved = closeTabs(
      activatedB.state,
      worktreeKeyValue,
      [bKey],
      { activeTabKey: aKey },
    )
    expect(activeRemoved.activeClosed).toBe(true)
    expect(activeRemoved.nextSelectionKey).toBe(aKey)
    expect(activeRemoved.state.worktrees[worktreeKeyValue]?.activeTabKey).toBe(aKey)
  })

  it('ignores an unknown batch and does not move another worktree selection', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'), feature)
    const mainKey = 'worktree:hst_1:repo_1:wt_main'
    const aKey = 'session:hst_1:repo_1:wt_main:ses_a'

    expect(closeTabs(state, mainKey, ['session:nope']).state).toBe(state)
    const result = closeTabs(state, mainKey, [aKey])
    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBeNull()
    expect(result.state.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_feature')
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
    expect(sessionTab(updated)?.state).toBe('exited')
    expect(sessionTab(state)?.state).toBe('live')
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
    expect(tabs.find((tab): tab is SessionWorkspaceTab => tab.kind === "session" && tab.sessionId === 'ses_a')?.attachRevision).toBe(1)
    expect(tabs.find((tab): tab is SessionWorkspaceTab => tab.kind === "session" && tab.sessionId === 'ses_b')?.attachRevision).toBe(0)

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
    expect(sessionTab(exited)?.attachRevision).toBe(0)

    const noBump = relaunchSessionTab(state, sessionSelection(session('ses_a', 'live')), {
      bumpAttach: false,
    })
    expect(sessionTab(noBump)?.attachRevision).toBe(0)
  })

  it('closes a session tab and returns the neighbour for selection', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = open(state, session('ses_b'))
    const worktreeKeyValue = state.activeWorktreeKey
    if (!worktreeKeyValue) throw new Error('missing worktree')

    const result = closeSessionTab(state, sessionSelection(session('ses_b')))
    expect(result.activeClosed).toBe(true)
    expect(result.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_a')
    expect(sessionTab(result.state)?.sessionId).toBe('ses_a')

    expect(closeSessionTab(state, sessionSelection(session('ses_missing'))).state).toBe(state)
  })

  it('applies snapshots and opens tabs by identity', () => {
    const identity: SessionTabIdentity = {
      hostId: host.id,
      repoId: repo.id,
      worktreeId: main.id,
      sessionId: 'ses_a',
    }
    const initial = createWorkspaceTabsState()
    expect(applySessionSnapshot(initial, identity, session('ses_a'))).toBe(initial)

    const opened = applySessionSnapshot(initial, identity, session('ses_a'), {
      ensureOpen: true,
    })
    expect(activeTab(opened)).toMatchObject({ sessionId: 'ses_a', state: 'live' })

    const renamed = session('ses_a', 'exited', 'Renamed')
    const synced = applySessionSnapshot(opened, identity, renamed)
    expect(activeTab(synced)).toMatchObject({
      title: 'Renamed',
      state: 'exited',
      attachRevision: 0,
    })

    const bumped = applySessionSnapshot(synced, identity, session('ses_a', 'live'), {
      bumpAttach: true,
    })
    expect(activeTab(bumped)).toMatchObject({ state: 'live', attachRevision: 1 })

    const closed = closeSessionTabByIdentity(synced, identity)
    expect(closed.activeClosed).toBe(true)
    expect(closed.state.worktrees['worktree:hst_1:repo_1:wt_main']?.tabs).toHaveLength(0)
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

describe('file tabs', () => {
  const identity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_main' }
  const worktreeKeyValue = 'worktree:hst_1:repo_1:wt_main'

  it('opens one tab per file path and reuses it', () => {
    let state = openFileTab(createWorkspaceTabsState(), identity, 'src/main.ts')
    expect(state.activeWorktreeKey).toBe(worktreeKeyValue)
    expect(activeTab(state)).toMatchObject({
      kind: 'file',
      key: fileTabKey(identity, 'src/main.ts'),
      path: 'src/main.ts',
      title: 'main.ts',
    })

    state = openFileTab(state, identity, 'src/main.ts')
    expect(activeWorktree(state)?.tabs).toHaveLength(1)
    expect(activeWorktree(state)?.activeTabKey).toBe(fileTabKey(identity, 'src/main.ts'))

    state = openFileTab(state, identity, 'README.md')
    expect(activeWorktree(state)?.tabs).toHaveLength(2)
    expect(activeTab(state)).toMatchObject({ kind: 'file', title: 'README.md' })
  })

  it('keeps a file beside session tabs and selects the worktree on activation', () => {
    let state = open(createWorkspaceTabsState(), session('ses_a'))
    state = openFileTab(state, identity, 'README.md')
    const fileKey = activeTab(state)?.key
    if (!fileKey) throw new Error('missing file tab')
    expect(activeWorktree(state)?.tabs.map((tab) => tab.kind)).toEqual(['session', 'file'])

    const activated = activateTab(state, worktreeKeyValue, fileKey)
    expect(activated?.selectedKey).toBe(worktreeKeyValue)
    expect(activeTab(activated?.state ?? state)?.kind).toBe('file')

    const closed = closeTab(activated?.state ?? state, worktreeKeyValue, fileKey)
    expect(closed.activeClosed).toBe(true)
    expect(closed.nextSelectionKey).toBe('session:hst_1:repo_1:wt_main:ses_a')
    expect(activeTab(closed.state)?.kind).toBe('session')
  })

  it('selects the worktree after closing the last file tab', () => {
    const state = openFileTab(createWorkspaceTabsState(), identity, 'README.md')
    const fileKey = activeTab(state)?.key
    if (!fileKey) throw new Error('missing file tab')

    const closed = closeTab(state, worktreeKeyValue, fileKey)
    expect(closed.nextSelectionKey).toBe(worktreeKeyValue)
    expect(activeWorktree(closed.state)?.tabs).toEqual([])
  })

  it('opens one read-only diff tab per revision comparison', () => {
    let state = openDiffTab(createWorkspaceTabsState(), identity, {
      from: 'parent1',
      to: 'commit1',
      path: 'src/main.ts',
      revisionLabel: 'abc12345',
    })
    expect(activeTab(state)).toMatchObject({
      kind: 'diff',
      key: diffTabKey(identity, 'parent1', 'commit1', 'src/main.ts'),
      from: 'parent1',
      to: 'commit1',
      path: 'src/main.ts',
      title: 'main.ts (abc12345)',
    })
    const diffKey = activeTab(state)?.key
    if (!diffKey) throw new Error('missing diff tab')

    state = openDiffTab(state, identity, {
      from: 'parent1',
      to: 'commit1',
      path: 'src/main.ts',
      revisionLabel: 'abc12345',
    })
    expect(activeWorktree(state)?.tabs).toHaveLength(1)

    const activated = activateTab(state, worktreeKeyValue, diffKey)
    expect(activated?.selectedKey).toBe(worktreeKeyValue)

    const closed = closeTab(state, worktreeKeyValue, diffKey)
    expect(closed.activeClosed).toBe(true)
    expect(closed.nextSelectionKey).toBe(worktreeKeyValue)
    expect(activeWorktree(closed.state)?.tabs).toEqual([])
  })

  it('opens one combined review tab per worktree and focuses it', () => {
    let state = openReviewTab(createWorkspaceTabsState(), identity)
    const key = reviewTabKey(identity)
    expect(activeTab(state)).toMatchObject({
      kind: 'review',
      key,
      title: 'All changes',
    })
    state = openReviewTab(state, identity)
    expect(activeWorktree(state)?.tabs).toHaveLength(1)

    const activated = activateTab(state, worktreeKeyValue, key)
    expect(activated?.selectedKey).toBe(worktreeKeyValue)
    const closed = closeTab(state, worktreeKeyValue, key)
    expect(closed.activeClosed).toBe(true)
    expect(closed.nextSelectionKey).toBe(worktreeKeyValue)
    expect(activeWorktree(closed.state)?.tabs).toEqual([])
  })

  it('renames open tabs under a moved file or folder', () => {
    let state = openFileTab(createWorkspaceTabsState(), identity, 'src/main.ts')
    state = openFileTab(state, identity, 'README.md')
    const renamed = renameFilePaths(state, identity, 'src', 'app')
    expect(activeWorktree(renamed)?.tabs.flatMap((tab) => tab.kind === 'file' ? [tab.path] : [])).toEqual([
      'app/main.ts',
      'README.md',
    ])
    expect(activeWorktree(renamed)?.activeTabKey).toBe(fileTabKey(identity, 'README.md'))

    const activeMain = activateTab(renamed, worktreeKeyValue, fileTabKey(identity, 'app/main.ts'))
    const renamedActive = renameFilePaths(
      activeMain?.state ?? renamed,
      identity,
      'app/main.ts',
      'app/index.ts',
    )
    const active = activeTab(renamedActive)
    expect(active?.kind).toBe('file')
    if (active?.kind === 'file') expect(active.path).toBe('app/index.ts')
  })

  it('closes tabs under deleted paths and picks the nearest survivor', () => {
    let state = openFileTab(createWorkspaceTabsState(), identity, 'README.md')
    state = openFileTab(state, identity, 'src/main.ts')
    state = openFileTab(state, identity, 'src/ui.ts')
    state = openFileTab(state, identity, 'package.json')
    const activated = activateTab(state, worktreeKeyValue, fileTabKey(identity, 'src/ui.ts'))
    state = activated?.state ?? state

    const result = closeFilePaths(state, identity, ['src'])
    expect(result.activeClosed).toBe(true)
    expect(activeWorktree(result.state)?.tabs.flatMap((tab) => tab.kind === 'file' ? [tab.path] : [])).toEqual([
      'README.md',
      'package.json',
    ])
    const active = activeTab(result.state)
    expect(active?.kind).toBe('file')
    if (active?.kind === 'file') expect(active.path).toBe('package.json')
    expect(result.nextSelectionKey).toBe(fileTabKey(identity, 'package.json'))
  })
})

describe('file tab hot-exit restore', () => {
  const mainIdentity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_main' }
  const featureIdentity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_feature' }
  const mainWorktreeKey = 'worktree:hst_1:repo_1:wt_main'
  const featureWorktreeKey = 'worktree:hst_1:repo_1:wt_feature'

  function fileTab(
    tabIdentity: { hostId: string; repoId: string; worktreeId: string },
    path: string,
  ): FileWorkspaceTab {
    return {
      kind: 'file',
      key: fileTabKey(tabIdentity, path),
      ...tabIdentity,
      path,
      title: path.split('/').pop() ?? path,
      preview: false,
      pinned: true,
    }
  }

  it('does not override an existing active worktree', () => {
    const state: WorkspaceTabsState = {
      activeWorktreeKey: featureWorktreeKey,
      worktrees: {
        [featureWorktreeKey]: {
          key: featureWorktreeKey,
          ...featureIdentity,
          tabs: [fileTab(featureIdentity, 'src/current.ts')],
          activeTabKey: fileTabKey(featureIdentity, 'src/current.ts'),
        },
      },
    }
    const snapshot: RestorableFileTabs = {
      activeWorktreeKey: mainWorktreeKey,
      worktrees: {
        [mainWorktreeKey]: {
          tabs: [fileTab(mainIdentity, 'src/stale.ts')],
          activeTabKey: fileTabKey(mainIdentity, 'src/stale.ts'),
        },
      },
    }

    const restored = restoreFileTabs(state, snapshot)

    expect(restored.activeWorktreeKey).toBe(featureWorktreeKey)
    expect(restored.worktrees[mainWorktreeKey]?.tabs.map((tab) => tab.path)).toEqual(['src/stale.ts'])
    expect(restored.worktrees[featureWorktreeKey]?.tabs.map((tab) => tab.path)).toEqual(['src/current.ts'])
  })

  it('adopts the snapshot active worktree when none is active', () => {
    const snapshot: RestorableFileTabs = {
      activeWorktreeKey: mainWorktreeKey,
      worktrees: {
        [mainWorktreeKey]: {
          tabs: [fileTab(mainIdentity, 'src/restored.ts')],
          activeTabKey: fileTabKey(mainIdentity, 'src/restored.ts'),
        },
      },
    }

    const restored = restoreFileTabs(createWorkspaceTabsState(), snapshot)

    expect(restored.activeWorktreeKey).toBe(mainWorktreeKey)
    expect(restored.worktrees[mainWorktreeKey]).toMatchObject({
      ...mainIdentity,
      activeTabKey: fileTabKey(mainIdentity, 'src/restored.ts'),
    })
    expect(restored.worktrees[mainWorktreeKey]?.tabs).toHaveLength(1)
  })

  it('keeps existing tabs and merges only missing worktrees', () => {
    const state: WorkspaceTabsState = {
      activeWorktreeKey: null,
      worktrees: {
        [mainWorktreeKey]: {
          key: mainWorktreeKey,
          ...mainIdentity,
          tabs: [fileTab(mainIdentity, 'src/local.ts')],
          activeTabKey: fileTabKey(mainIdentity, 'src/local.ts'),
        },
      },
    }
    const snapshot: RestorableFileTabs = {
      activeWorktreeKey: featureWorktreeKey,
      worktrees: {
        [mainWorktreeKey]: {
          tabs: [fileTab(mainIdentity, 'src/disk.ts')],
          activeTabKey: fileTabKey(mainIdentity, 'src/disk.ts'),
        },
        [featureWorktreeKey]: {
          tabs: [fileTab(featureIdentity, 'src/feature.ts')],
          activeTabKey: fileTabKey(featureIdentity, 'src/feature.ts'),
        },
      },
    }

    const restored = restoreFileTabs(state, snapshot)

    expect(restored.activeWorktreeKey).toBe(featureWorktreeKey)
    expect(restored.worktrees[mainWorktreeKey]?.tabs.map((tab) => tab.path)).toEqual(['src/local.ts'])
    expect(restored.worktrees[featureWorktreeKey]?.tabs.map((tab) => tab.path)).toEqual(['src/feature.ts'])
  })

  it('ignores a snapshot active worktree that was not restored', () => {
    const snapshot: RestorableFileTabs = {
      activeWorktreeKey: 'worktree:hst_1:repo_1:wt_missing',
      worktrees: {},
    }

    const restored = restoreFileTabs(createWorkspaceTabsState(), snapshot)

    expect(restored.activeWorktreeKey).toBeNull()
  })
})
