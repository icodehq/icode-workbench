import { describe, expect, it } from 'vitest'
import type { BranchInfo } from '@shared/client/api/branches'
import {
  branchRefValue,
  defaultBranchRef,
  groupBranchRefs,
  isDefaultBranchRef,
} from './branch-refs'

function branch(name: string, local: boolean, extra: Partial<BranchInfo> = {}): BranchInfo {
  return {
    name,
    fullName: local ? `refs/heads/${name}` : `refs/remotes/${name}`,
    oid: 'abc',
    head: false,
    local,
    ...extra,
  }
}

describe('branch refs', () => {
  const branches = [
    branch('feature', true),
    branch('master', true, { head: true }),
    branch('origin/master', false),
    branch('origin/feature/voice', false),
  ]

  it('prefers the default branch and keeps remote values as full refs', () => {
    expect(defaultBranchRef(branches, 'master')?.name).toBe('master')
    expect(defaultBranchRef([branch('origin/master', false), branch('other', true)], 'master')?.name)
      .toBe('origin/master')
    expect(defaultBranchRef([], 'master')).toBeNull()
    expect(branchRefValue(branches[1]!)).toBe('master')
    expect(branchRefValue(branches[2]!)).toBe('refs/remotes/origin/master')
    expect(isDefaultBranchRef(branches[2]!, 'master')).toBe(true)
  })

  it('matches remote defaults stored with the remote prefix or full ref', () => {
    const remote = branch('origin/master', false)
    expect(isDefaultBranchRef(remote, 'origin/master')).toBe(true)
    expect(isDefaultBranchRef(remote, 'refs/remotes/origin/master')).toBe(true)
    expect(defaultBranchRef([branch('other', true), remote], 'origin/master')?.name)
      .toBe('origin/master')
  })

  it('groups local before remote and keeps the default branch first', () => {
    const grouped = groupBranchRefs(branches, 'master', '')
    expect(grouped.groups.map((group) => group.kind)).toEqual(['local', 'remote'])
    expect(grouped.groups[0]!.branches.map((entry) => entry.name)).toEqual(['master', 'feature'])
    expect(grouped.groups[1]!.branches.map((entry) => entry.name))
      .toEqual(['origin/master', 'origin/feature/voice'])
  })

  it('filters by name and full ref, ranking prefix matches first', () => {
    const filtered = groupBranchRefs(branches, 'master', 'feature')
    expect(filtered.total).toBe(2)
    expect(filtered.groups.flatMap((group) => group.branches).map((entry) => entry.name))
      .toEqual(['feature', 'origin/feature/voice'])

    const remoteOnly = groupBranchRefs(branches, 'master', 'origin/')
    expect(remoteOnly.groups.map((group) => group.kind)).toEqual(['remote'])
    expect(remoteOnly.total).toBe(2)
  })

  it('caps the rendered options and reports truncation', () => {
    const many = Array.from({ length: 5 }, (_, index) => branch(`b${String(index)}`, true))
    const grouped = groupBranchRefs(many, '', '', 3)
    expect(grouped.total).toBe(5)
    expect(grouped.limited).toBe(true)
    expect(grouped.groups[0]!.branches).toHaveLength(3)
  })
})
