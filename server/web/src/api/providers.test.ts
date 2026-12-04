import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createProvider,
  deleteProvider,
  listProviders,
  updateProvider,
} from './providers'

const provider = {
  id: 'prv_1',
  harness: 'claude',
  name: 'Relay',
  baseUrl: 'https://relay.example.com',
  model: 'claude-opus-5-5',
  authStyle: 'auth_token',
  hasKey: true,
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('provider api', () => {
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

  it('lists providers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { providers: [provider] }))
    const result = await listProviders()
    expect(result.providers).toEqual([provider])
    expect(fetchMock).toHaveBeenCalledWith('/v1/providers', expect.objectContaining({
      credentials: 'same-origin',
    }))
  })

  it('creates, updates, and deletes a provider', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { provider }))

    await createProvider({
      harness: 'claude',
      name: 'Relay',
      baseUrl: 'https://relay.example.com',
      model: 'claude-opus-5-5',
      authStyle: 'auth_token',
      apiKey: 'secret',
    })
    expect(call(0)[0]).toBe('/v1/providers')
    expect(call(0)[1].method).toBe('POST')
    expect(call(0)[1].body).toBe(JSON.stringify({
      harness: 'claude',
      name: 'Relay',
      baseUrl: 'https://relay.example.com',
      model: 'claude-opus-5-5',
      authStyle: 'auth_token',
      apiKey: 'secret',
    }))

    await updateProvider('prv/1', { name: 'New name' })
    expect(call(1)[0]).toBe('/v1/providers/prv%2F1')
    expect(call(1)[1].method).toBe('PATCH')
    expect(call(1)[1].body).toBe(JSON.stringify({ name: 'New name' }))

    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }))
    const removed = await deleteProvider('prv_1')
    expect(removed.ok).toBe(true)
    expect(call(2)[0]).toBe('/v1/providers/prv_1')
    expect(call(2)[1].method).toBe('DELETE')
  })
})
