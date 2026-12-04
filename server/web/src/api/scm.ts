import { request } from './client'
import type {
  GitBatchResult,
  GitCommitResult,
  GitIntegrationResult,
  GitOperationKind,
  GitPathTarget,
  GitResetMode,
  GitUpstreamResult,
} from '../types/scm'
import type { GitRemote } from '../types/scm'

function gitPath(hostId: string, worktreeId: string, action: string): string {
  return `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/git/${action}`
}

export function stagePaths(
  hostId: string,
  worktreeId: string,
  targets: GitPathTarget[],
  signal?: AbortSignal,
): Promise<GitBatchResult> {
  return request<GitBatchResult>(gitPath(hostId, worktreeId, 'stage'), {
    method: 'POST',
    body: { targets },
    signal,
  })
}

export function unstagePaths(
  hostId: string,
  worktreeId: string,
  targets: GitPathTarget[],
  signal?: AbortSignal,
): Promise<GitBatchResult> {
  return request<GitBatchResult>(gitPath(hostId, worktreeId, 'unstage'), {
    method: 'POST',
    body: { targets },
    signal,
  })
}

export function discardPaths(
  hostId: string,
  worktreeId: string,
  targets: GitPathTarget[],
  expectedRevision?: string,
  signal?: AbortSignal,
): Promise<GitBatchResult> {
  return request<GitBatchResult>(gitPath(hostId, worktreeId, 'discardPaths'), {
    method: 'POST',
    body: { targets, ...(expectedRevision ? { expectedRevision } : {}) },
    signal,
  })
}

export function resolveConflict(
  hostId: string,
  worktreeId: string,
  path: string,
): Promise<unknown> {
  return request<unknown>(gitPath(hostId, worktreeId, 'resolveConflict'), {
    method: 'POST',
    body: { path },
  })
}

export function commitChanges(
  hostId: string,
  worktreeId: string,
  message: string,
  options: { all?: boolean; signOff?: boolean; allowEmpty?: boolean; noVerify?: boolean } = {},
): Promise<GitCommitResult> {
  return request<GitCommitResult>(gitPath(hostId, worktreeId, 'commit'), {
    method: 'POST',
    body: { message, ...options },
  })
}

export function amendCommit(
  hostId: string,
  worktreeId: string,
  message: string,
  options: { sign?: boolean } = {},
): Promise<GitCommitResult> {
  return request<GitCommitResult>(gitPath(hostId, worktreeId, 'amend'), {
    method: 'POST',
    body: { message, ...options },
  })
}

export function listRemotes(hostId: string, worktreeId: string): Promise<GitRemote[]> {
  return request<{ remotes: GitRemote[] }>(gitPath(hostId, worktreeId, 'remotes'), {
    method: 'POST',
    body: {},
  }).then((result) => result.remotes)
}

export function fetchRemote(
  hostId: string,
  worktreeId: string,
  remote?: string,
): Promise<unknown> {
  return request<unknown>(gitPath(hostId, worktreeId, 'fetch'), {
    method: 'POST',
    body: remote ? { remote } : {},
  })
}

export function pullBranch(
  hostId: string,
  worktreeId: string,
  rebase = false,
): Promise<GitUpstreamResult> {
  return request<GitUpstreamResult>(gitPath(hostId, worktreeId, 'pull'), {
    method: 'POST',
    body: { rebase },
  })
}

export function pushBranch(hostId: string, worktreeId: string): Promise<GitUpstreamResult> {
  return request<GitUpstreamResult>(gitPath(hostId, worktreeId, 'push'), {
    method: 'POST',
    body: {},
  })
}

export function publishBranch(hostId: string, worktreeId: string): Promise<GitUpstreamResult> {
  return request<GitUpstreamResult>(gitPath(hostId, worktreeId, 'publish'), {
    method: 'POST',
    body: {},
  })
}

export function pushTo(
  hostId: string,
  worktreeId: string,
  input: { remote: string; remoteBranch: string; localBranch?: string },
): Promise<GitUpstreamResult> {
  return request<GitUpstreamResult>(gitPath(hostId, worktreeId, 'pushTo'), {
    method: 'POST',
    body: input,
  })
}

export function mergeRef(
  hostId: string,
  worktreeId: string,
  ref: string,
): Promise<GitIntegrationResult> {
  return request<GitIntegrationResult>(gitPath(hostId, worktreeId, 'merge'), {
    method: 'POST',
    body: { ref },
  })
}

export function cherryPickCommit(
  hostId: string,
  worktreeId: string,
  oid: string,
): Promise<GitIntegrationResult> {
  return request<GitIntegrationResult>(gitPath(hostId, worktreeId, 'cherryPick'), {
    method: 'POST',
    body: { oid },
  })
}

export function revertCommit(
  hostId: string,
  worktreeId: string,
  oid: string,
): Promise<GitIntegrationResult> {
  return request<GitIntegrationResult>(gitPath(hostId, worktreeId, 'revert'), {
    method: 'POST',
    body: { oid },
  })
}

export function resetToCommit(
  hostId: string,
  worktreeId: string,
  oid: string,
  mode: GitResetMode,
): Promise<{ oid: string; branch?: string }> {
  return request<{ oid: string; branch?: string }>(gitPath(hostId, worktreeId, 'reset'), {
    method: 'POST',
    body: { oid, mode },
  })
}

export function gitOperationState(
  hostId: string,
  worktreeId: string,
): Promise<GitOperationKind> {
  return request<{ operation: GitOperationKind }>(gitPath(hostId, worktreeId, 'operationState'), {
    method: 'POST',
    body: {},
  }).then((result) => result.operation)
}

export function continueGitOperation(
  hostId: string,
  worktreeId: string,
): Promise<GitIntegrationResult> {
  return request<GitIntegrationResult>(gitPath(hostId, worktreeId, 'continueOperation'), {
    method: 'POST',
    body: {},
  })
}

export function abortGitOperation(
  hostId: string,
  worktreeId: string,
): Promise<{ operation: GitOperationKind }> {
  return request<{ operation: GitOperationKind }>(gitPath(hostId, worktreeId, 'abortOperation'), {
    method: 'POST',
    body: {},
  })
}
