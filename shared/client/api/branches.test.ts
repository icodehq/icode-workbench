import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listBranches } from './branches'

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('branches api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('requests remote-tracking branches when includeRemotes is set', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      branches: [{
        name: 'origin/main', fullName: 'refs/remotes/origin/main',
        oid: 'abc', head: false, local: false,
      }],
    }))

    const result = await listBranches('host/one', 'repo/two', { includeRemotes: true })

    expect(result).toEqual([expect.objectContaining({ name: 'origin/main', local: false })])
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/repos/repo%2Ftwo/branches?includeRemotes=true',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('keeps the local-only request by default', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ branches: [] }))

    await listBranches('hst_1', 'repo_1')

    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/hst_1/repos/repo_1/branches',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })
})
