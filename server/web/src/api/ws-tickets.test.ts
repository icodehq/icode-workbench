import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEventsTicket, createTerminalTicket } from './ws-tickets'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('terminal ticket api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    document.cookie = 'icode_csrf=csrf-token; path=/'
  })

  afterEach(() => {
    document.cookie = 'icode_csrf=; Max-Age=0; path=/'
    vi.unstubAllGlobals()
  })

  it('requests a terminal ticket with the session identity', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      ticket: 'ws_ticket',
      expiresAt: '2026-01-01T00:00:30Z',
    }))
    const controller = new AbortController()

    const result = await createTerminalTicket('hst_1', 'ses_1', controller.signal)

    expect(result).toEqual({
      ticket: 'ws_ticket',
      expiresAt: '2026-01-01T00:00:30Z',
    })
    const [path, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/ws-tickets')
    expect(options.method).toBe('POST')
    expect(options.signal).toBe(controller.signal)
    expect(options.credentials).toBe('same-origin')
    expect((options.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
    expect(JSON.parse(String(options.body))).toEqual({
      purpose: 'terminal',
      hostId: 'hst_1',
      sessionId: 'ses_1',
    })
  })

  it('preserves the API error code', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {
      error: { code: 'host_offline', message: 'host is offline' },
    }))

    await expect(createTerminalTicket('hst_1', 'ses_1')).rejects.toMatchObject({
      status: 503,
      code: 'host_offline',
    })
  })

  it('requests an events ticket without a session', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      ticket: 'ws_events',
      expiresAt: '2026-01-01T00:00:30Z',
    }))

    await createEventsTicket('hst_1')

    const [path, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/ws-tickets')
    expect(JSON.parse(String(options.body))).toEqual({
      purpose: 'events',
      hostId: 'hst_1',
    })
  })
})
