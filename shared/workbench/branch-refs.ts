import type { BranchInfo } from '@shared/client/api/branches'

export type BranchGroupKind = 'local' | 'remote'

export interface BranchGroup {
  kind: BranchGroupKind
  branches: BranchInfo[]
}

export interface BranchGroupsResult {
  groups: BranchGroup[]
  total: number
  limited: boolean
}

export const MAX_VISIBLE_BRANCHES = 200

/** The wire value for a branch: remote refs stay full so they cannot collide
 * with a local branch that shares the `origin/name` short label. */
export function branchRefValue(branch: BranchInfo): string {
  return branch.local ? branch.name : branch.fullName
}

function remoteBranchOf(branch: BranchInfo): string {
  const prefix = 'refs/remotes/'
  const full = branch.fullName.startsWith(prefix)
    ? branch.fullName.slice(prefix.length)
    : branch.name
  const slash = full.indexOf('/')
  return slash < 0 ? full : full.slice(slash + 1)
}

export function isDefaultBranchRef(branch: BranchInfo, defaultBranch: string): boolean {
  if (defaultBranch === '') return false
  if (branch.name === defaultBranch || branch.fullName === defaultBranch) return true
  return !branch.local && remoteBranchOf(branch) === defaultBranch
}

/** Pick the repository default first, then the first local, then any branch. */
export function defaultBranchRef(
  branches: readonly BranchInfo[],
  defaultBranch: string,
): BranchInfo | null {
  if (branches.length === 0) return null
  if (defaultBranch !== '') {
    const local = branches.find((branch) => branch.local && isDefaultBranchRef(branch, defaultBranch))
    if (local !== undefined) return local
    const remote = branches.find((branch) => !branch.local && isDefaultBranchRef(branch, defaultBranch))
    if (remote !== undefined) return remote
  }
  return branches.find((branch) => branch.local) ?? branches[0] ?? null
}

function matchRank(branch: BranchInfo, needle: string): number {
  if (needle === '') return 0
  const name = branch.name.toLowerCase()
  if (name === needle) return 0
  if (name.startsWith(needle)) return 1
  if (branch.fullName.toLowerCase().startsWith(needle)) return 2
  return 3
}

/**
 * Group local branches before remote-tracking branches, keep the default
 * branch first, and cap the rendered list so large repositories stay fluid.
 */
export function groupBranchRefs(
  branches: readonly BranchInfo[],
  defaultBranch: string,
  query: string,
  limit = MAX_VISIBLE_BRANCHES,
): BranchGroupsResult {
  const needle = query.trim().toLowerCase()
  const matched = branches.filter((branch) => {
    if (needle === '') return true
    return (branch.name.toLowerCase().includes(needle)
      || branch.fullName.toLowerCase().includes(needle))
  })
  const sorted = [...matched].sort((left, right) => {
    if (left.local !== right.local) return left.local ? -1 : 1
    if (needle !== '') {
      const rank = matchRank(left, needle) - matchRank(right, needle)
      if (rank !== 0) return rank
    }
    const leftDefault = isDefaultBranchRef(left, defaultBranch)
    const rightDefault = isDefaultBranchRef(right, defaultBranch)
    if (leftDefault !== rightDefault) return leftDefault ? -1 : 1
    const byName = left.name.localeCompare(right.name)
    return byName !== 0 ? byName : left.fullName.localeCompare(right.fullName)
  })
  const visible = sorted.slice(0, Math.max(0, limit))
  const groups: BranchGroup[] = []
  const local = visible.filter((branch) => branch.local)
  const remote = visible.filter((branch) => !branch.local)
  if (local.length > 0) groups.push({ kind: 'local', branches: local })
  if (remote.length > 0) groups.push({ kind: 'remote', branches: remote })
  return { groups, total: sorted.length, limited: sorted.length > visible.length }
}
