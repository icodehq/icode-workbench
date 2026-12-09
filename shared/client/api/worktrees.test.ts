import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWorktree,
  listWorktrees,
  previewWorktreeRemoval,
  removeWorktree,
} from './worktrees'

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

describe('worktree mutation api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function call(index = 0): [string, RequestInit] {
    return fetchMock.mock.calls[index] as [string, RequestInit]
  }

  it('creates a worktree', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { worktree }))

    const result = await createWorktree('host/one', 'repo/two', {
      branch: 'feature/x',
      baseRef: 'main',
    })

    expect(result.worktree).toEqual(worktree)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/repos/repo%2Ftwo/worktrees')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ branch: 'feature/x', baseRef: 'main' }))
  })

  it('previews removal without a mutation', async () => {
    const preview = {
      pathExists: true,
      dirtyFiles: 2,
      dirtyExact: true,
      unmergedCommits: 1,
      branch: 'feature/x',
      branchExists: true,
      sessionCount: 2,
    }
    fetchMock.mockResolvedValue(jsonResponse(200, preview))

    const result = await previewWorktreeRemoval('host_1', 'wt/one')

    expect(result).toEqual(preview)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/worktrees/wt%2Fone/removalPreview')
    expect(init.method).toBe('GET')
  })

  it('removes a worktree with deleteBranch and removeSessions queries', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, {
      result: { worktreeId: 'wt_1', branchDeleted: true },
    }))

    await removeWorktree('host_1', 'wt_1', true)
    expect(call(0)[0]).toBe(
      '/v1/hosts/host_1/worktrees/wt_1?deleteBranch=true&removeSessions=false',
    )
    expect(call(0)[1].method).toBe('DELETE')

    await removeWorktree('host_1', 'wt_1', false, true)
    expect(call(1)[0]).toBe(
      '/v1/hosts/host_1/worktrees/wt_1?deleteBranch=false&removeSessions=true',
    )
  })
})
