import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listProviders } from './providers'

const provider = {
  id: 'prv_1',
  name: 'Relay',
  harness: 'claude',
  model: 'claude-opus-5-5',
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
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists providers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { providers: [provider] }))

    const result = await listProviders()

    expect(result.providers).toEqual([provider])
    expect(fetchMock).toHaveBeenCalledWith('/v1/providers', expect.objectContaining({
      credentials: 'same-origin',
    }))
  })
})
