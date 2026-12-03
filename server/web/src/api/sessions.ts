import { request } from './client'
import type { Session } from '../types/session'

export function listSessions(
  hostId: string,
  worktreeId: string,
): Promise<{ sessions: Session[]; truncated: boolean }> {
  return request<{ sessions: Session[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions?worktreeId=${encodeURIComponent(worktreeId)}`,
  )
}
