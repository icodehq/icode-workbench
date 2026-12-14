import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import {
  addRepoToList,
  addSessionToMap,
  addWorktreeToList,
  removeFleetSession,
  removeSessionFromMap,
  removeWorktreeFromList,
  removeWorktreeSnapshot,
  renameHostInList,
  renameRepoInList,
  replaceSessionInMap,
  upsertFleetSession,
  upsertRepoSnapshot,
  upsertSessionSnapshot,
  upsertWorktreeSnapshot,
} from '@shared/workbench/tree-mutations'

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

const worktree: Worktree = {
  id: 'wt_1',
  repoId: repo.id,
  kind: 'managed',
  path: '/repo/wt_1',
  branch: 'feature/x',
  baseRef: 'main',
  baseOid: 'abc',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function session(id: string, title = `Session ${id}`): Session {
  return {
    id,
    worktreeId: worktree.id,
    title,
    harness: 'claude',
    providerId: 'prv_1',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

describe('tree cache mutations', () => {
  it('replaces a session in the map that holds it', () => {
    const current = {
      'worktree:a': [session('ses_1'), session('ses_2')],
      'worktree:b': [session('ses_3')],
    }
    const updated = session('ses_1', 'Renamed')

    const next = replaceSessionInMap(current, updated)
    expect(next['worktree:a']?.[0]?.title).toBe('Renamed')
    expect(next['worktree:a']?.[1]).toEqual(current['worktree:a']?.[1])
    expect(next['worktree:b']).toEqual(current['worktree:b'])
    expect(current['worktree:a']?.[0]?.title).toBe('Session ses_1')

    expect(replaceSessionInMap(current, session('ses_missing'))).toBe(current)
  })

  it('removes a session from every cache', () => {
    const current = {
      'worktree:a': [session('ses_1'), session('ses_2')],
      'worktree:b': [session('ses_2')],
    }

    const next = removeSessionFromMap(current, 'ses_2')
    expect(next['worktree:a']).toHaveLength(1)
    expect(next['worktree:b']).toHaveLength(0)
    expect(removeSessionFromMap(current, 'ses_missing')).toBe(current)
  })

  it('adds a session without duplicating an existing one', () => {
    const current = { 'worktree:a': [session('ses_1')] }
    const added = addSessionToMap(current, 'worktree:a', session('ses_2'))
    expect(added['worktree:a']?.map((entry) => entry.id)).toEqual(['ses_1', 'ses_2'])

    expect(addSessionToMap(added, 'worktree:a', session('ses_2'))).toBe(added)
    expect(addSessionToMap(current, 'worktree:b', session('ses_1'))['worktree:b']).toEqual([
      session('ses_1'),
    ])
  })

  it('adds or replaces repos and worktrees by id', () => {
    const renamed = { ...repo, name: 'renamed' }
    expect(addRepoToList([repo], renamed)).toEqual([renamed])
    expect(addRepoToList([repo], { ...repo, id: 'repo_2' })).toHaveLength(2)
    expect(renameRepoInList([repo], renamed)).toEqual([renamed])

    const ready = { ...worktree, state: 'ready' as const }
    expect(addWorktreeToList([worktree], { ...worktree, state: 'creating' })).toEqual([
      { ...worktree, state: 'creating' },
    ])
    expect(addWorktreeToList([], ready)).toEqual([ready])
    expect(removeWorktreeFromList([worktree, { ...worktree, id: 'wt_2' }], 'wt_1')).toEqual([
      { ...worktree, id: 'wt_2' },
    ])
  })

  it('renames a host by id', () => {
    const renamed = { ...host, name: 'renamed' }
    expect(renameHostInList([host, { ...host, id: 'hst_2' }], renamed)).toEqual([
      renamed,
      { ...host, id: 'hst_2' },
    ])
  })

  it('applies live session snapshots to the loaded worktree', () => {
    const key = 'worktree:hst_1:repo_1:wt_1'
    const current = { [key]: [session('ses_1')] }

    const updated = upsertSessionSnapshot(current, session('ses_1', 'Renamed'))
    expect(updated[key]?.[0]?.title).toBe('Renamed')

    const created = upsertSessionSnapshot(updated, session('ses_2'))
    expect(created[key]?.map((entry) => entry.id)).toEqual(['ses_1', 'ses_2'])
    expect(upsertSessionSnapshot({}, session('ses_3'))).toEqual({})
  })

  it('applies live repo and worktree snapshots only to loaded parents', () => {
    const repoCacheKey = 'repo:hst_1:repo_1'
    const repos = { hst_1: [repo] }
    expect(upsertRepoSnapshot(repos, 'hst_1', { ...repo, name: 'renamed' })).toEqual({
      hst_1: [{ ...repo, name: 'renamed' }],
    })
    expect(upsertRepoSnapshot(repos, 'hst_2', repo)).toBe(repos)

    const worktrees = { [repoCacheKey]: [worktree] }
    expect(upsertWorktreeSnapshot(worktrees, 'hst_1', { ...worktree, state: 'creating' }))
      .toEqual({ [repoCacheKey]: [{ ...worktree, state: 'creating' }] })
    expect(upsertWorktreeSnapshot(worktrees, 'hst_1', { ...worktree, id: 'wt_2' }))
      .toEqual({ [repoCacheKey]: [worktree, { ...worktree, id: 'wt_2' }] })
    expect(upsertWorktreeSnapshot({}, 'hst_1', worktree)).toEqual({})

    expect(removeWorktreeSnapshot(worktrees, 'wt_1')).toEqual({ [repoCacheKey]: [] })
    expect(removeWorktreeSnapshot(worktrees, 'wt_missing')).toBe(worktrees)
  })

  it('merges live fleet sessions', () => {
    const current = { hst_1: [session('ses_1')] }
    const updated = upsertFleetSession(current, 'hst_1', session('ses_1', 'Renamed'))
    expect(updated.hst_1?.[0]?.title).toBe('Renamed')

    const created = upsertFleetSession(updated, 'hst_1', session('ses_2'))
    expect(created.hst_1?.map((entry) => entry.id)).toEqual(['ses_1', 'ses_2'])
    expect(upsertFleetSession(created, 'hst_2', session('ses_3'))).toEqual({
      hst_1: created.hst_1,
      hst_2: [session('ses_3')],
    })

    expect(removeFleetSession(created, 'ses_2').hst_1?.map((entry) => entry.id))
      .toEqual(['ses_1'])
    expect(removeFleetSession(created, 'ses_missing')).toBe(created)
  })
})
