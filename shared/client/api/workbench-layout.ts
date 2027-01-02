import type {
  WorkbenchLayoutDocument,
  WorkbenchLayoutOpsRequest,
  WorkbenchLayoutResponse,
} from '../types/workbench-layout'
import { ApiError, request } from './client'

export function getWorkbenchLayout(
  options: { signal?: AbortSignal } = {},
): Promise<WorkbenchLayoutResponse> {
  return request<WorkbenchLayoutResponse>('/v1/workbench/layout', { signal: options.signal })
}

export function applyWorkbenchLayoutOps(
  input: WorkbenchLayoutOpsRequest,
  options: { signal?: AbortSignal } = {},
): Promise<WorkbenchLayoutResponse> {
  return request<WorkbenchLayoutResponse>('/v1/workbench/layout/ops', {
    method: 'POST',
    body: input,
    signal: options.signal,
  })
}

export function seedWorkbenchLayout(
  layout: WorkbenchLayoutDocument,
  baseRevision?: number,
): Promise<WorkbenchLayoutResponse> {
  const body: { layout: WorkbenchLayoutDocument; baseRevision?: number } = { layout }
  if (baseRevision !== undefined) body.baseRevision = baseRevision
  return request<WorkbenchLayoutResponse>('/v1/workbench/layout', { method: 'PUT', body })
}

/** Extract the authoritative `{layout, revision}` carried by a 409 conflict. */
export function workbenchLayoutConflict(error: unknown): WorkbenchLayoutResponse | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  const candidates = [
    error.details,
    error.body,
  ] as Array<{ layout?: WorkbenchLayoutDocument; revision?: number } | undefined>
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.layout !== undefined && typeof candidate.revision === 'number') {
      return { layout: candidate.layout, revision: candidate.revision }
    }
  }
  return null
}
