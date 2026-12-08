import { request } from './client'
import type { Harness } from '../types/harness'

export function listHarnesses(
  hostId: string,
): Promise<{ harnesses: Harness[]; truncated: boolean }> {
  return request<{ harnesses: Harness[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/harnesses`,
  )
}
