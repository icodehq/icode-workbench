import { describe, expect, it } from 'vitest'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import {
  buildHostRows,
  emptyHostKey,
  hostKey,
  parseWorkbenchKey,
  repoKey,
  repoPrimaryLabel,
  repoSecondaryLabel,
  resolveSelection,
  selectionKey,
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

describe('workbench tree model', () => {
  it('round-trips namespaced keys', () => {
    expect(parseWorkbenchKey(hostKey('host_1'))).toEqual({ kind: 'host', hostId: 'host_1' })
    expect(parseWorkbenchKey(repoKey('host_1', 'repo_1'))).toEqual({
      kind: 'repo',
      hostId: 'host_1',
      repoId: 'repo_1',
    })
    expect(parseWorkbenchKey(emptyHostKey('host_1'))).toEqual({ kind: 'empty', hostId: 'host_1' })
    expect(parseWorkbenchKey('worktree:one')).toBeNull()
  })

  it('derives and resolves a repo selection', () => {
    const selection = { kind: 'repo' as const, host, repo }
    expect(selectionKey(selection)).toBe(repoKey(host.id, repo.id))
    expect(resolveSelection(selectionKey(selection), [host], { [host.id]: [repo] })).toEqual(selection)
    expect(resolveSelection(repoKey(host.id, repo.id), [], {})).toBeNull()
  })

  it('distinguishes unloaded and empty repo lists', () => {
    const rows = buildHostRows([host, otherHost], { [host.id]: [] })
    expect(rows[0]).toMatchObject({ empty: true, repos: [] })
    expect(rows[1]).toMatchObject({ empty: false, repos: null })
  })

  it('uses the default branch first and only repeats a different repo name', () => {
    expect(repoPrimaryLabel(repo)).toBe('main')
    expect(repoSecondaryLabel(repo)).toBe('atlas-console')
    expect(repoPrimaryLabel({ ...repo, defaultBranch: '' })).toBe('atlas-console')
    expect(repoSecondaryLabel({ ...repo, defaultBranch: 'atlas-console' })).toBe('')
  })
})
