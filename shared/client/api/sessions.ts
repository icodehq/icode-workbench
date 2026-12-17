import { request } from './client'
import type { Session } from '../types/session'

export interface SessionLaunchResult {
  session: Session
  warnings: string[] | null
}

export function listSessions(
  hostId: string,
  worktreeId: string,
): Promise<{ sessions: Session[]; truncated: boolean }> {
  return request<{ sessions: Session[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions?worktreeId=${encodeURIComponent(worktreeId)}`,
  )
}

/** Every session on a host, for the fleet attention queue. */
export function listHostSessions(
  hostId: string,
): Promise<{ sessions: Session[]; truncated: boolean }> {
  return request<{ sessions: Session[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions`,
  )
}

/** Consume a finished turn's unread marker. */
export function markSessionRead(
  hostId: string,
  sessionId: string,
): Promise<{ cleared: boolean }> {
  return request<{ cleared: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/read`,
    { method: 'POST' },
  )
}

export function createSession(
  hostId: string,
  worktreeId: string,
  input: {
    title?: string
    kind?: 'terminal' | 'chat'
    harness: string
    /** Omit or pass an empty string to use the machine's CLI configuration. */
    providerId?: string
    approvalMode?: 'default' | 'unattended'
    permissionMode?: 'ask' | 'accept-edits' | 'auto' | 'full-access'
    /** Worktree-relative starting folder for shell terminals. */
    cwd?: string
    cols?: number
    rows?: number
  },
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/sessions`,
    { method: 'POST', body: input },
  )
}

/** Dismiss a session's terminal attention (failure or unexpected exit). */
export function acknowledgeSession(
  hostId: string,
  sessionId: string,
): Promise<{ session: Session }> {
  return request<{ session: Session }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/acknowledge`,
    { method: 'POST' },
  )
}

export function updateSession(
  hostId: string,
  sessionId: string,
  input: {
    title?: string
    permissionMode?: 'ask' | 'accept-edits' | 'auto' | 'full-access'
  },
): Promise<{ session: Session }> {
  return request<{ session: Session }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'PATCH', body: input },
  )
}

export function renameSession(
  hostId: string,
  sessionId: string,
  title: string,
): Promise<{ session: Session }> {
  return updateSession(hostId, sessionId, { title })
}

/** One session snapshot, used by ended/unavailable preview tabs. */
export function getSession(
  hostId: string,
  sessionId: string,
): Promise<{ session: Session }> {
  return request<{ session: Session }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}`,
  )
}

export function stopSession(
  hostId: string,
  sessionId: string,
): Promise<{ session: Session }> {
  return request<{ session: Session }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/stop`,
    { method: 'POST' },
  )
}

export function resumeSession(
  hostId: string,
  sessionId: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/resume`,
    { method: 'POST' },
  )
}

export function restartSession(
  hostId: string,
  sessionId: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/restart`,
    { method: 'POST' },
  )
}

export function removeSession(
  hostId: string,
  sessionId: string,
): Promise<{ result: { sessionId: string } }> {
  return request<{ result: { sessionId: string } }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  )
}
