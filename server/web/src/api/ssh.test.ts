import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sshGenerate, sshStatus, sshTest, sshTrust } from './ssh'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('ssh api', () => {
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

  it('uses the host-scoped status route', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { sshAvailable: true, keys: [] }))
    await sshStatus('host/one', { attemptId: 'attempt_1' })
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/ssh/status')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ attemptId: 'attempt_1' }))
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
  })

  it('generates a key with consent', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: 'created', publicKey: 'ssh-ed25519 A' }))
    await sshGenerate('host_1', { repoId: 'repo_1' }, true)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/ssh/generate')
    expect(init.body).toBe(JSON.stringify({ repoId: 'repo_1', consent: true }))
  })

  it('tests a URL and trusts fingerprints', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { status: 'ok' }))
    await sshTest('host_1', { attemptId: 'a' }, 'git@example.com:org/repo.git')
    expect(call(0)[0]).toBe('/v1/hosts/host_1/ssh/test')
    expect(call(0)[1].body).toBe(JSON.stringify({
      attemptId: 'a', url: 'git@example.com:org/repo.git',
    }))

    await sshTrust('host_1', { attemptId: 'a' }, {
      host: 'example.com', port: 22, fingerprints: ['SHA256:abc'],
    })
    expect(call(1)[0]).toBe('/v1/hosts/host_1/ssh/trust')
    expect(call(1)[1].body).toBe(JSON.stringify({
      attemptId: 'a', host: 'example.com', port: 22, fingerprints: ['SHA256:abc'],
    }))
  })
})
