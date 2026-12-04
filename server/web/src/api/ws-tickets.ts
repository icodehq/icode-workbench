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
