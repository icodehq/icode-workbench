import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listHosts, renameHost, revokeHost } from './hosts'

const host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('host api', () => {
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

  it('lists hosts', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { hosts: [host] }))

    const result = await listHosts()

    expect(result.hosts).toEqual([host])
    expect(fetchMock).toHaveBeenCalledWith('/v1/hosts', expect.objectContaining({
      credentials: 'same-origin',
    }))
  })

  it('renames a host with PATCH', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { host }))

    const result = await renameHost('hst/one', 'renamed')

    expect(result.host).toEqual(host)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/hst%2Fone')
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ name: 'renamed' }))
  })

  it('revokes a host with DELETE', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }))

    const result = await revokeHost('hst_1')

    expect(result.ok).toBe(true)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/hst_1')
    expect(init.method).toBe('DELETE')
  })
})
