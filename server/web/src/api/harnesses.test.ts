import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listHarnesses } from './harnesses'

const harness = {
  id: 'claude',
  label: 'Claude Code',
  status: 'available',
  version: '2.1.0',
  reason: null,
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('harness api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists harnesses for an encoded host', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      harnesses: [harness],
      truncated: false,
    }))

    const result = await listHarnesses('host/one')

    expect(result).toEqual({ harnesses: [harness], truncated: false })
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/harnesses',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })
})
