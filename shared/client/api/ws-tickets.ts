import { request } from './client'

export interface TerminalTicket {
  ticket: string
  expiresAt: string
}

/**
 * Issue a single-use terminal ticket. The ticket is consumed by the terminal
 * WebSocket handshake and expires quickly, so call this immediately before
 * opening the socket and never cache the result.
 */
export function createTerminalTicket(
  hostId: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<TerminalTicket> {
  return request<TerminalTicket>('/v1/ws-tickets', {
    method: 'POST',
    signal,
    body: {
      purpose: 'terminal',
      hostId,
      sessionId,
    },
  })
}

/**
 * Issue a single-use host-events ticket. The ticket is consumed by the events
 * WebSocket handshake.
 */
export function createEventsTicket(
  hostId: string,
  signal?: AbortSignal,
): Promise<TerminalTicket> {
  return request<TerminalTicket>('/v1/ws-tickets', {
    method: 'POST',
    signal,
    body: { purpose: 'events', hostId },
  })
}

/**
 * Issue a single-use repository-operation ticket. The ticket is consumed by the
 * repo-operations WebSocket handshake.
 */
export function createRepoOperationTicket(
  hostId: string,
  signal?: AbortSignal,
): Promise<TerminalTicket> {
  return request<TerminalTicket>('/v1/ws-tickets', {
    method: 'POST',
    signal,
    body: { purpose: 'repo', hostId },
  })
}

/**
 * Issue a single-use worktree file-watch ticket. The ticket is consumed by the
 * files watch WebSocket handshake.
 */
export function createFilesTicket(
  hostId: string,
  worktreeId: string,
  signal?: AbortSignal,
): Promise<TerminalTicket> {
  return request<TerminalTicket>('/v1/ws-tickets', {
    method: 'POST',
    signal,
    body: { purpose: 'files', hostId, worktreeId },
  })
}

/**
 * Issue a single-use group-events ticket. The ticket is consumed by the
 * API-wide groups events WebSocket handshake; no host id is required.
 */
export function createGroupEventsTicket(signal?: AbortSignal): Promise<TerminalTicket> {
  return request<TerminalTicket>('/v1/ws-tickets', {
    method: 'POST',
    signal,
    body: { purpose: 'group-events' },
  })
}
