import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSession,
  getSession,
  listHostSessions,
  listSessions,
  markSessionRead,
  removeSession,
  renameSession,
  restartSession,
  resumeSession,
  stopSession,
} from './sessions'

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
    document.cookie = 'icode_csrf=csrf-token'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.cookie = 'icode_csrf=; Max-Age=0'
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

  it('fetches one session snapshot on an encoded route', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { session }))

    const result = await getSession('host/one', 'ses/two')

    expect(result).toEqual({ session })
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/sessions/ses%2Ftwo',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('preserves the snapshot error code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, {
      error: { code: 'session_not_found', message: 'session not found' },
    }))

    await expect(getSession('host_1', 'ses_missing')).rejects.toMatchObject({
      status: 404,
      code: 'session_not_found',
    })
  })

  it('lists every session on a host for the attention queue', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { sessions: [session], truncated: false }))

    const result = await listHostSessions('host/one')

    expect(result.sessions).toEqual([session])
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/sessions',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('marks a finished turn read', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { cleared: true }))

    const result = await markSessionRead('host/one', 'ses/one')

    expect(result.cleared).toBe(true)
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/host%2Fone/sessions/ses%2Fone/read')
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
  })
})

describe('session lifecycle api', () => {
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

  it('creates a session on the host worktree route', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { session, warnings: ['trust seeded'] }))

    const result = await createSession('host/one', 'wt/two', {
      harness: 'claude',
      providerId: 'prov_1',
      title: 'Fix sidebar',
      approvalMode: 'unattended',
    })

    expect(result).toEqual({ session, warnings: ['trust seeded'] })
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/worktrees/wt%2Ftwo/sessions',
      expect.anything(),
    )
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/worktrees/wt%2Ftwo/sessions')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({
      harness: 'claude',
      providerId: 'prov_1',
      title: 'Fix sidebar',
      approvalMode: 'unattended',
    }))
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
  })

  it('sends a shell terminal cwd when provided', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { session, warnings: null }))
    await createSession('hst_1', 'wt_1', { harness: 'shell', cwd: 'src/ui' })
    const [, init] = call()
    expect(init.body).toBe(JSON.stringify({ harness: 'shell', cwd: 'src/ui' }))
  })

  it('renames a session with PATCH', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { session }))

    const result = await renameSession('host_1', 'ses_1', 'New title')

    expect(result.session).toEqual(session)
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/sessions/ses_1')
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ title: 'New title' }))
  })

  it('stops a session without a body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { session }))

    await stopSession('host/one', 'ses/one')

    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host%2Fone/sessions/ses%2Fone/stop')
    expect(init.method).toBe('POST')
    expect(init.body).toBeUndefined()
    expect(init.headers).toBeInstanceOf(Headers)
  })

  it('resumes and restarts from their action routes', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { session, warnings: null }))

    const resumed = await resumeSession('host_1', 'ses_1')
    expect(resumed.session).toEqual(session)
    expect(call(0)[0]).toBe('/v1/hosts/host_1/sessions/ses_1/resume')
    expect(call(0)[1].method).toBe('POST')

    const restarted = await restartSession('host_1', 'ses_1')
    expect(restarted.session).toEqual(session)
    expect(call(1)[0]).toBe('/v1/hosts/host_1/sessions/ses_1/restart')
    expect(call(1)[1].method).toBe('POST')
  })

  it('removes a session with DELETE', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { result: { sessionId: 'ses_1' } }))

    const result = await removeSession('host_1', 'ses_1')

    expect(result.result.sessionId).toBe('ses_1')
    const [path, init] = call()
    expect(path).toBe('/v1/hosts/host_1/sessions/ses_1')
    expect(init.method).toBe('DELETE')
  })

  it('preserves lifecycle error codes', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, {
      error: { code: 'session_live', message: 'session is live' },
    }))

    await expect(stopSession('host_1', 'ses_1')).rejects.toMatchObject({
      status: 409,
      code: 'session_live',
    })
  })
})

describe('session permission mode update', () => {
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

  it('patches permissionMode without a title', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { session: { ...session, kind: 'chat' } }))
    const { updateSession } = await import('./sessions')

    await updateSession('host_1', 'ses_1', { permissionMode: 'auto' })

    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/host_1/sessions/ses_1')
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ permissionMode: 'auto' }))
  })
})
