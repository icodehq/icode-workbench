import { request } from './client'
import type {
  CreateReviewThreadInput,
  ReviewFileView,
  ReviewSnapshot,
  ReviewThread,
  TerminalPromptResult,
} from '../types/review'

function reviewPath(hostId: string, worktreeId: string, action = ''): string {
  const base = `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/review`
  return action === '' ? base : `${base}/${action}`
}

export function listReview(
  hostId: string,
  worktreeId: string,
  signal?: AbortSignal,
): Promise<ReviewSnapshot> {
  return request<ReviewSnapshot>(reviewPath(hostId, worktreeId), { signal }).then((result) => ({
    threads: result.threads ?? [],
    views: result.views ?? [],
  }))
}

export function createReviewThread(
  hostId: string,
  worktreeId: string,
  input: CreateReviewThreadInput,
  signal?: AbortSignal,
): Promise<ReviewThread> {
  return request<{ thread: ReviewThread }>(reviewPath(hostId, worktreeId, 'threads'), {
    method: 'POST',
    body: input,
    signal,
  }).then((result) => result.thread)
}

export function addReviewComment(
  hostId: string,
  worktreeId: string,
  threadId: string,
  body: string,
  signal?: AbortSignal,
): Promise<ReviewThread> {
  return request<{ thread: ReviewThread }>(
    reviewPath(hostId, worktreeId, `threads/${encodeURIComponent(threadId)}/comments`),
    { method: 'POST', body: { body }, signal },
  ).then((result) => result.thread)
}

export function updateReviewComment(
  hostId: string,
  worktreeId: string,
  threadId: string,
  commentId: string,
  body: string,
  signal?: AbortSignal,
): Promise<ReviewThread> {
  return request<{ thread: ReviewThread }>(
    reviewPath(
      hostId,
      worktreeId,
      `threads/${encodeURIComponent(threadId)}/comments/${encodeURIComponent(commentId)}`,
    ),
    { method: 'PATCH', body: { body }, signal },
  ).then((result) => result.thread)
}

export function deleteReviewThread(
  hostId: string,
  worktreeId: string,
  threadId: string,
  signal?: AbortSignal,
): Promise<void> {
  return request<{ deleted: boolean }>(
    reviewPath(hostId, worktreeId, `threads/${encodeURIComponent(threadId)}`),
    { method: 'DELETE', signal },
  ).then(() => undefined)
}

export function setReviewThreadResolved(
  hostId: string,
  worktreeId: string,
  threadId: string,
  resolved: boolean,
  signal?: AbortSignal,
): Promise<ReviewThread> {
  return request<{ thread: ReviewThread }>(
    reviewPath(hostId, worktreeId, `threads/${encodeURIComponent(threadId)}`),
    { method: 'PATCH', body: { resolved }, signal },
  ).then((result) => result.thread)
}

export function markReviewCommentsSent(
  hostId: string,
  worktreeId: string,
  commentIds: string[],
  sessionId: string,
  label: string,
  signal?: AbortSignal,
): Promise<ReviewThread[]> {
  return request<{ threads: ReviewThread[] }>(reviewPath(hostId, worktreeId, 'mark-sent'), {
    method: 'POST',
    body: { commentIds, sessionId, label },
    signal,
  }).then((result) => result.threads ?? [])
}

export function setReviewFileViewed(
  hostId: string,
  worktreeId: string,
  filePath: string,
  diffHash: string,
  viewed: boolean,
  signal?: AbortSignal,
): Promise<ReviewFileView[]> {
  return request<{ views: ReviewFileView[] }>(reviewPath(hostId, worktreeId, 'views'), {
    method: 'POST',
    body: { filePath, diffHash, viewed },
    signal,
  }).then((result) => result.views ?? [])
}

/** Send a batched review prompt to one live terminal agent session. */
export function sendTerminalPrompt(
  hostId: string,
  sessionId: string,
  text: string,
  options: { submit?: boolean; signal?: AbortSignal } = {},
): Promise<TerminalPromptResult> {
  return request<TerminalPromptResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/terminal/prompt`,
    {
      method: 'POST',
      body: {
        text,
        ...(options.submit !== undefined ? { submit: options.submit } : {}),
      },
      signal: options.signal,
    },
  )
}
