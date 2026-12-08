import { request } from './client'
import type {
  GitApplyPatchMode,
  GitApplyPatchResult,
  GitBlameResult,
  GitCommitDetail,
  GitDiff,
  GitFileAtRevision,
  GitLog,
  GitStatus,
} from '../types/git'

function gitPath(hostId: string, worktreeId: string, action: string): string {
  return `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/git/${action}`
}

export function gitStatus(
  hostId: string,
  worktreeId: string,
  includeStats = false,
  signal?: AbortSignal,
): Promise<GitStatus> {
  return request<GitStatus>(gitPath(hostId, worktreeId, 'status'), {
    method: 'POST',
    body: { includeStats },
    signal,
  })
}

export function gitCheckIgnore(
  hostId: string,
  worktreeId: string,
  paths: string[],
  signal?: AbortSignal,
): Promise<string[]> {
  return request<{ ignored: string[] }>(gitPath(hostId, worktreeId, 'checkIgnore'), {
    method: 'POST',
    body: { paths },
    signal,
  }).then((result) => result.ignored)
}

export function gitDiff(
  hostId: string,
  worktreeId: string,
  path: string,
  scope: 'staged' | 'unstaged' | 'untracked' | 'conflict' = 'unstaged',
  signal?: AbortSignal,
): Promise<GitDiff> {
  return request<GitDiff>(gitPath(hostId, worktreeId, 'diff'), {
    method: 'POST',
    body: { path, scope },
    signal,
  })
}

export function gitFileAtRevision(
  hostId: string,
  worktreeId: string,
  path: string,
  rev = 'HEAD',
  signal?: AbortSignal,
): Promise<GitFileAtRevision> {
  return request<GitFileAtRevision>(gitPath(hostId, worktreeId, 'fileAtRevision'), {
    method: 'POST',
    body: { path, rev },
    signal,
  })
}

export function gitApplyPatch(
  hostId: string,
  worktreeId: string,
  path: string,
  patch: string,
  mode: GitApplyPatchMode,
  signal?: AbortSignal,
): Promise<GitApplyPatchResult> {
  return request<GitApplyPatchResult>(gitPath(hostId, worktreeId, 'applyPatch'), {
    method: 'POST',
    body: { path, patch, mode },
    signal,
  })
}

export function gitBlame(
  hostId: string,
  worktreeId: string,
  path: string,
  signal?: AbortSignal,
): Promise<GitBlameResult> {
  return request<GitBlameResult>(gitPath(hostId, worktreeId, 'blame'), {
    method: 'POST',
    body: { path },
    signal,
  })
}

export function gitLog(
  hostId: string,
  worktreeId: string,
  options: { limit?: number; skip?: number; ref?: string; path?: string } = {},
  signal?: AbortSignal,
): Promise<GitLog> {
  return request<GitLog>(gitPath(hostId, worktreeId, 'log'), {
    method: 'POST',
    body: options,
    signal,
  })
}

export function gitCommitDetail(
  hostId: string,
  worktreeId: string,
  oid: string,
  parent?: string,
  signal?: AbortSignal,
): Promise<GitCommitDetail> {
  return request<GitCommitDetail>(gitPath(hostId, worktreeId, 'commitDetail'), {
    method: 'POST',
    body: { oid, ...(parent ? { parent } : {}) },
    signal,
  })
}

export function gitRevisionFileDiff(
  hostId: string,
  worktreeId: string,
  input: { from: string; to: string; path: string; oldPath?: string },
  signal?: AbortSignal,
): Promise<GitDiff> {
  return request<GitDiff>(gitPath(hostId, worktreeId, 'revisionFileDiff'), {
    method: 'POST',
    body: input,
    signal,
  })
}
