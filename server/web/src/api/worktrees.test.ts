import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listWorktrees } from './worktrees'

const worktree = {
  id: 'wt_1',
  repoId: 'repo_1',
  kind: 'primary' as const,
  path: '/home/olive/atlas-console',
  branch: 'main',
  baseRef: 'main',
  baseOid: 'abc123',
  state: 'ready' as const,
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('worktree api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists worktrees for an encoded host and repo', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      worktrees: [worktree],
      truncated: true,
    }))

    const result = await listWorktrees('host/one', 'repo/two')

    expect(result).toEqual({ worktrees: [worktree], truncated: true })
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/repos/repo%2Ftwo/worktrees',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('preserves the API error code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, {
      error: { code: 'repo_not_found', message: 'repository not found' },
    }))

    await expect(listWorktrees('host_1', 'repo_missing')).rejects.toMatchObject({
      status: 404,
      code: 'repo_not_found',
    })
  })
})
