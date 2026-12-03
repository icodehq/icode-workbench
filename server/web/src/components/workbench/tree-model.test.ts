import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import {
  buildHostRows,
  emptyHostKey,
  emptyWorktreesKey,
  hostKey,
  parseWorkbenchKey,
  repoKey,
  repoPrimaryLabel,
  repoSecondaryLabel,
  resolveSelection,
  selectionKey,
  worktreeBranchLabel,
  worktreeKey,
  worktreeKindLabel,
  worktreePrimaryLabel,
  worktreeStateLabel,
  worktreeStateTone,
  type WorkbenchData,
} from './tree-model'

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

const repoKeyValue = repoKey(host.id, repo.id)

function data(overrides: Partial<WorkbenchData> = {}): WorkbenchData {
  return {
    hosts: [host],
    reposByHost: { [host.id]: [repo] },
    worktreesByRepo: { [repoKeyValue]: [managedWorktree, primaryWorktree] },
    truncatedByRepo: {},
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
    expect(parseWorkbenchKey(emptyHostKey('host_1'))).toEqual({
      kind: 'empty-host',
      hostId: 'host_1',
    })
    expect(parseWorkbenchKey(emptyWorktreesKey('host_1', 'repo_1'))).toEqual({
      kind: 'empty-worktrees',
      hostId: 'host_1',
      repoId: 'repo_1',
    })
    expect(parseWorkbenchKey('worktree:one')).toBeNull()
    expect(parseWorkbenchKey('repo:one')).toBeNull()
  })

  it('resolves host, repo, and worktree selections', () => {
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

  it('uses readable labels and state tones', () => {
    expect(repoPrimaryLabel(repo)).toBe('main')
    expect(repoSecondaryLabel(repo)).toBe('atlas-console')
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
  })
})
