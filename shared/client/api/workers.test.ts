import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanupBotWorker, listBotWorkers, stopBotWorker } from './workers'
import type { BotWorker } from '../types/worker'

const worker: BotWorker = {
  id: 'wrk_1',
  botHostId: 'host_1',
  botId: 'bot_nova',
  botChatId: 'ses_home',
  hostId: 'host_2',
  hostName: 'WSL',
  hostOnline: true,
  repoId: 'repo_1',
  repoName: 'iCode',
  worktreeId: 'wt_1',
  sessionId: 'ses_work',
  title: 'Fix login',
  prompt: 'Fix it.',
  status: 'running',
  createdAt: '2026-12-24T10:00:00Z',
  updatedAt: '2026-12-24T10:00:00Z',
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('workers api', () => {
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

  it('lists workers under the Bot route', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { workers: [worker] }))
    const result = await listBotWorkers('host/1', 'bot/two')
    expect(result.workers).toEqual([worker])
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/hosts/host%2F1/bots/bot%2Ftwo/workers')
  })

  it('stops a worker with CSRF', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { worker: { ...worker, status: 'stopped' } }))
    const result = await stopBotWorker('host_1', 'bot_nova', 'wrk/1')
    expect(result.worker.status).toBe('stopped')
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/host_1/bots/bot_nova/workers/wrk%2F1/stop')
    expect(init.method).toBe('POST')
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
  })

  it('cleans up a worker with the optional deleteBranch flag', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      worker: { ...worker, status: 'completed', cleanedAt: '2026-12-24T10:05:00Z' },
    }))
    const result = await cleanupBotWorker('host_1', 'bot_nova', 'wrk/1', true)
    expect(result.worker.cleanedAt).toBe('2026-12-24T10:05:00Z')
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/host_1/bots/bot_nova/workers/wrk%2F1/cleanup')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ deleteBranch: true }))
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
  })
})
