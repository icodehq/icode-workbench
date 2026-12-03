import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listSessions } from './sessions'

const session = {
  id: 'ses_1',
  worktreeId: 'wt_1',
  title: 'Fix sidebar overflow',
  harness: 'claude',
  providerId: 'prov_1',
  state: 'live' as const,
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('session api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists sessions for an encoded host and worktree', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      sessions: [session],
      truncated: true,
    }))

    const result = await listSessions('host/one', 'wt/two')

    expect(result).toEqual({ sessions: [session], truncated: true })
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/sessions?worktreeId=wt%2Ftwo',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('preserves the API error code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {
      error: { code: 'host_offline', message: 'host is offline' },
    }))

    await expect(listSessions('host_1', 'wt_1')).rejects.toMatchObject({
      status: 503,
      code: 'host_offline',
    })
  })
})
