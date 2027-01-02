import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browseDirectories, createRepo, inspectRepo, listRepos, persistCloneCredential, removeRepo, renameRepo, updateRepo } from './repos'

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

  it('updates only the provided repository fields with PATCH', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { repo }))

    await updateRepo('host_1', 'repo_1', { defaultBranch: 'feature' })
    expect(call(0)[1].body).toBe(JSON.stringify({ defaultBranch: 'feature' }))

    await updateRepo('host_1', 'repo_1', { name: 'renamed', defaultBranch: 'feature' })
    expect(call(1)[1].body).toBe(JSON.stringify({ name: 'renamed', defaultBranch: 'feature' }))
  })
})

describe('repository onboarding api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    document.cookie = 'icode_csrf=csrf-token'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.cookie = 'icode_csrf=; Max-Age=0'
  })

  function call(index = 0): [string, RequestInit] {
    return fetchMock.mock.calls[index] as [string, RequestInit]
  }

  it('browses host directories with an optional path and hidden flag', async () => {
    const listing = {
      path: '/home/u',
      parent: '/home',
      home: '/home/u',
      entries: [{ name: 'src', path: '/home/u/src', hasGit: false }],
      truncated: false,
    }
    fetchMock.mockImplementation(async () => jsonResponse(200, listing))

    const result = await browseDirectories('host/one', {
      path: '/home/u',
      showHidden: true,
    })

    expect(result).toEqual(listing)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/fs/browse')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ path: '/home/u', showHidden: true }))
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')

    await browseDirectories('host_1')
    expect(call(1)[1].body).toBe('{}')
  })

  it('inspects a folder on the host', async () => {
    const inspection = {
      kind: 'gitless',
      path: '/home/u/project',
      root: '',
      currentBranch: '',
      hasCommit: false,
      detached: false,
      identity: { configured: false, name: '', email: '' },
      canInitialize: true,
    }
    fetchMock.mockResolvedValue(jsonResponse(200, inspection))

    const result = await inspectRepo('host_1', '/home/u/project')

    expect(result).toEqual(inspection)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/repos/inspect')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ path: '/home/u/project' }))
  })

  it('removes a repository with DELETE', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { repoId: 'repo_1' }))
    const result = await removeRepo('host_1', 'repo_1')
    expect(result.repoId).toBe('repo_1')
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/repos/repo_1')
    expect(init.method).toBe('DELETE')
  })

  it('persists a pending clone credential', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: 'stored' }))
    const result = await persistCloneCredential('host_1', {
      operationId: 'str_1', repoId: 'repo_1', mode: 'store',
    })
    expect(result).toEqual({ status: 'stored' })
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/repos/credentialPersist')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({
      operationId: 'str_1', repoId: 'repo_1', mode: 'store',
    }))
  })

  it('preserves onboarding error codes', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, {
      error: { code: 'path_not_found', message: 'path not found' },
    }))

    await expect(browseDirectories('host_1', { path: '/missing' })).rejects.toMatchObject({
      status: 404,
      code: 'path_not_found',
    })
  })
})
