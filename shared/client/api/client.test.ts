import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, RUNTIME_UNAVAILABLE_MESSAGE, request } from './client'

function textResponse(status: number, body: string, statusText = ''): Response {
  return new Response(body, {
    status,
    statusText,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('api client non-JSON errors and idempotent retry', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    document.cookie = 'icode_csrf=csrf-token; path=/'
  })

  afterEach(() => {
    vi.useRealTimers()
    document.cookie = 'icode_csrf=; Max-Age=0; path=/'
    vi.unstubAllGlobals()
  })

  it('never surfaces statusText for non-JSON 502/503/504', async () => {
    for (const [status, code] of [
      [502, 'runtime_unavailable'],
      [503, 'runtime_unavailable'],
      [504, 'gateway_timeout'],
    ] as const) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValue(textResponse(status, 'Local API request failed', 'Bad Gateway'))
      const failure = await request('/v1/hosts', { method: 'POST', body: {} }).catch((error) => error)
      expect(failure).toBeInstanceOf(ApiError)
      expect(failure.status).toBe(status)
      expect(failure.code).toBe(code)
      expect(failure.message).toBe(RUNTIME_UNAVAILABLE_MESSAGE)
      expect(failure.message).not.toContain('Bad Gateway')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('falls back to a readable message for other non-JSON statuses', async () => {
    fetchMock.mockResolvedValue(textResponse(500, 'boom', 'Internal Server Error'))
    const failure = await request('/v1/hosts', { method: 'POST', body: {} }).catch((error) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure.status).toBe(500)
    expect(failure.code).toBe('request_failed')
    expect(failure.message).toBe('Request failed (HTTP 500)')

    fetchMock.mockReset()
    fetchMock.mockResolvedValue(textResponse(404, 'missing', 'Not Found'))
    const notFound = await request('/v1/hosts/missing').catch((error) => error)
    expect(notFound.message).toBe('Request failed (HTTP 404)')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps JSON error payloads, status, code, requestId and details unchanged', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, {
      error: {
        code: 'last_admin',
        message: 'cannot remove the last active admin',
        requestId: 'req_1',
        details: { admins: 1 },
      },
    }))
    const failure = await request('/v1/users/usr_1', { method: 'PATCH', body: { role: 'member' } })
      .catch((error) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({
      status: 409,
      code: 'last_admin',
      message: 'cannot remove the last active admin',
      requestId: 'req_1',
      details: { admins: 1 },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries GET on non-JSON 502/503/504 with bounded backoff until success', async () => {
    vi.useFakeTimers()
    fetchMock
      .mockResolvedValueOnce(textResponse(502, 'Bad Gateway', 'Bad Gateway'))
      .mockResolvedValueOnce(textResponse(503, 'Service Unavailable', 'Service Unavailable'))
      .mockResolvedValueOnce(jsonResponse(200, { hosts: [] }))

    const pending = request<{ hosts: unknown[] }>('/v1/hosts')
    await vi.advanceTimersByTimeAsync(299)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(699)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await expect(pending).resolves.toEqual({ hosts: [] })
  })

  it('gives up after three GET attempts and maps the final status', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => textResponse(503, 'Service Unavailable', 'Service Unavailable'))
    const pending = request('/v1/hosts').catch((error) => error)
    await vi.advanceTimersByTimeAsync(300)
    await vi.advanceTimersByTimeAsync(700)
    const failure = await pending
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure.status).toBe(503)
    expect(failure.code).toBe('runtime_unavailable')
    expect(failure.message).toBe(RUNTIME_UNAVAILABLE_MESSAGE)
  })

  it('retries HEAD on 502 and never retries non-idempotent methods', async () => {
    vi.useFakeTimers()
    fetchMock
      .mockResolvedValueOnce(textResponse(502, 'Bad Gateway', 'Bad Gateway'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    const head = request('/v1/hosts', { method: 'HEAD' })
    await vi.advanceTimersByTimeAsync(300)
    await expect(head).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValue(textResponse(502, 'Bad Gateway', 'Bad Gateway'))
      const failure = await request('/v1/hosts', { method, body: { a: 1 } }).catch((error) => error)
      expect(failure, method).toBeInstanceOf(ApiError)
      expect(failure.status, method).toBe(502)
      expect(failure.message, method).toBe(RUNTIME_UNAVAILABLE_MESSAGE)
      expect(fetchMock, method).toHaveBeenCalledTimes(1)
    }
  })

  it('does not retry JSON error 5xx bodies or 4xx responses', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValue(jsonResponse(503, {
      error: { code: 'host_offline', message: 'host is offline' },
    }))
    const failure = await request('/v1/hosts').catch((error) => error)
    expect(failure).toMatchObject({ status: 503, code: 'host_offline', message: 'host is offline' })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockReset()
    fetchMock.mockResolvedValue(jsonResponse(503, { error: null }))
    const opaque = await request('/v1/hosts').catch((error) => error)
    expect(opaque).toMatchObject({
      status: 503,
      code: 'runtime_unavailable',
      message: RUNTIME_UNAVAILABLE_MESSAGE,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockReset()
    fetchMock.mockResolvedValue(textResponse(400, 'bad request', 'Bad Request'))
    const bad = await request('/v1/hosts').catch((error) => error)
    expect(bad).toMatchObject({ status: 400, code: 'request_failed', message: 'Request failed (HTTP 400)' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('honors AbortSignal during backoff and rejects without retrying further', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    fetchMock.mockResolvedValue(textResponse(503, 'Service Unavailable', 'Service Unavailable'))
    const pending = request('/v1/hosts', { signal: controller.signal }).catch((error) => error)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    controller.abort()
    const failure = await pending
    expect(failure).toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not retry when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('aborted', 'AbortError'))
    const abort = new DOMException('aborted', 'AbortError')
    fetchMock.mockImplementation(async () => { throw abort })
    const failure = await request('/v1/hosts', { signal: controller.signal }).catch((error) => error)
    expect(failure).toBe(abort)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries GET on network rejection and keeps POST untouched', async () => {
    vi.useFakeTimers()
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    const pending = request<{ ok: boolean }>('/v1/hosts')
    await vi.advanceTimersByTimeAsync(300)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockReset()
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const failure = await request('/v1/hosts', { method: 'POST', body: {} }).catch((error) => error)
    expect(failure).toBeInstanceOf(TypeError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reuses credentials, headers and rawBody across retry attempts', async () => {
    vi.useFakeTimers()
    const blob = new Blob(['hello'], { type: 'text/plain' })
    fetchMock
      .mockResolvedValueOnce(textResponse(502, 'Bad Gateway', 'Bad Gateway'))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    const pending = request('/v1/upload', { method: 'GET', rawBody: blob })
    await vi.advanceTimersByTimeAsync(300)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit
      expect(init.credentials).toBe('same-origin')
      expect(init.body).toBe(blob)
      expect((init.headers as Headers).get('Content-Type')).toBe('text/plain')
    }
  })

  it('still sends the CSRF header on unsafe requests', async () => {
    fetchMock.mockResolvedValue(textResponse(502, 'Bad Gateway', 'Bad Gateway'))
    const failure = await request('/v1/items', { method: 'POST', body: { a: 1 } }).catch((error) => error)
    expect(failure).toMatchObject({ status: 502, code: 'runtime_unavailable' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
    expect(init.body).toBe(JSON.stringify({ a: 1 }))
  })
})
