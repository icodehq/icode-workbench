import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyWorkbenchLayoutOps,
  getWorkbenchLayout,
  seedWorkbenchLayout,
  workbenchLayoutConflict,
} from './workbench-layout'
import { ApiError } from './client'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('workbench layout api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    document.cookie = 'icode_csrf=csrf-token; path=/'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.cookie = 'icode_csrf=; Max-Age=0; path=/'
  })

  it('gets the layout and sends ops with baseRevision and CSRF', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      layout: { version: 1, folders: [], root: [] }, revision: 2,
    }))
    const fetched = await getWorkbenchLayout()
    expect(fetched.revision).toBe(2)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/workbench/layout')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      layout: { version: 1, folders: [], root: ['h1:bot_a'] }, revision: 3,
    }))
    const updated = await applyWorkbenchLayoutOps({
      baseRevision: 2,
      opId: 'op_1',
      op: {
        type: 'move_key',
        key: 'h1:bot_a',
        target: { kind: 'root' },
        placement: { kind: 'last' },
      },
    })
    expect(updated.revision).toBe(3)
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe('/v1/workbench/layout/ops')
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
    expect(JSON.parse(String(init.body))).toEqual({
      baseRevision: 2,
      opId: 'op_1',
      op: {
        type: 'move_key',
        key: 'h1:bot_a',
        target: { kind: 'root' },
        placement: { kind: 'last' },
      },
    })
  })

  it('seeds a local layout with PUT and exposes 409 conflict details', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      layout: { version: 1, folders: [], root: [] }, revision: 1,
    }))
    await seedWorkbenchLayout({ version: 1, folders: [], root: ['h1:bot_a'] })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/v1/workbench/layout')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({
      layout: { version: 1, folders: [], root: ['h1:bot_a'] },
    })

    const conflict = {
      layout: { version: 1, folders: [], root: ['h1:bot_b'] },
      revision: 4,
    }
    fetchMock.mockResolvedValueOnce(jsonResponse(409, {
      error: {
        code: 'layout_conflict',
        message: 'conflict',
        details: conflict,
      },
      ...conflict,
    }))
    let error: unknown
    try {
      await applyWorkbenchLayoutOps({
        baseRevision: 2,
        op: { type: 'create_folder', name: 'Team' },
      })
    } catch (cause) {
      error = cause
    }
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, code: 'layout_conflict' })
    expect(workbenchLayoutConflict(error)).toEqual(conflict)
    expect(workbenchLayoutConflict(new ApiError(400, 'invalid_request', 'bad'))).toBeNull()
  })
})
