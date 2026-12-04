import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepo, listRepos, renameRepo } from './repos'

const repo = {
  id: 'repo_1',
  path: '/home/olive/atlas-console',
  name: 'atlas-console',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('repo api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists a host repositories', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { repositories: [repo] }))

    const result = await listRepos('host/one')

    expect(result.repositories).toEqual([repo])
    expect(fetchMock).toHaveBeenCalledWith('/v1/hosts/host%2Fone/repos', expect.objectContaining({
      credentials: 'same-origin',
    }))
  })

  it('preserves the API error code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {
      error: { code: 'host_offline', message: 'host is offline' },
    }))

    await expect(listRepos('host_1')).rejects.toMatchObject({
      status: 503,
      code: 'host_offline',
    })
  })
})

describe('repo mutation api', () => {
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

  it('adds a repository to a host', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { repo }))

    const result = await createRepo('host/one', {
      path: '/srv/atlas',
      name: 'atlas',
      defaultBranch: 'main',
    })

    expect(result.repo).toEqual(repo)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/repos')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({
      path: '/srv/atlas',
      name: 'atlas',
      defaultBranch: 'main',
    }))
  })

  it('renames a repository with PATCH', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { repo }))

    const result = await renameRepo('host_1', 'repo_1', 'renamed')

    expect(result.repo).toEqual(repo)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/repos/repo_1')
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ name: 'renamed' }))
  })
})
