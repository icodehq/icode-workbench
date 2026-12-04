import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Session } from '../../types/session'
import type { Worktree } from '../../types/worktree'
import {
  addRepoToList,
  addSessionToMap,
  addWorktreeToList,
  removeSessionFromMap,
  removeWorktreeFromList,
  renameHostInList,
  renameRepoInList,
  replaceSessionInMap,
} from './tree-mutations'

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
})
