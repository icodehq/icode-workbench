import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBot,
  deleteBot,
  ensureBotHomeChat,
  getBot,
  listBotChats,
  listBots,
  startFreshBotChat,
  updateBot,
} from './bots'
import type { Bot } from '../types/bot'

const bot: Bot = {
  id: 'bot_nova',
  name: 'Nova',
  role: 'Chief of Staff',
  avatarShape: 'orb',
  avatarColor: 'ink',
  harness: 'claude',
  providerId: '',
  permissionMode: 'ask',
  model: '',
  instructions: 'Keep it short.',
  workspacePath: '/data/bots/bot_nova',
  workspaceManaged: true,
  createdAt: '2026-12-23T10:00:00Z',
  updatedAt: '2026-12-23T10:00:00Z',
}

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('bots api', () => {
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

  it('lists and fetches bots on encoded host routes', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { bots: [bot], workspaceRoot: '/data/bots' }))
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { bot }))
    const list = await listBots('host/one')
    expect(list).toEqual({ bots: [bot], workspaceRoot: '/data/bots' })
    expect(call(0)[0]).toBe('/v1/hosts/host%2Fone/bots')
    const one = await getBot('host/one', 'bot/two')
    expect(one).toEqual({ bot })
    expect(call(1)[0]).toBe('/v1/hosts/host%2Fone/bots/bot%2Ftwo')
  })

  it('creates and updates bots with JSON bodies and CSRF', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { bot }))
    await createBot('host_1', { name: 'Nova', harness: 'claude', instructions: 'Keep it short.' })
    let [path, init] = call(0)
    expect(path).toBe('/v1/hosts/host_1/bots')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ name: 'Nova', harness: 'claude', instructions: 'Keep it short.' }))
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { bot }))
    await updateBot('host_1', 'bot_nova', { name: 'Nova II', permissionMode: 'auto' })
    ;[path, init] = call(1)
    expect(path).toBe('/v1/hosts/host_1/bots/bot_nova')
    expect(init.method).toBe('PATCH')
    expect(init.body).toBe(JSON.stringify({ name: 'Nova II', permissionMode: 'auto' }))

    const session = { id: 'ses_new', harness: 'antigravity' }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { bot, session }))
    const switched = await updateBot('host_1', 'bot_nova', {
      harness: 'antigravity', providerId: '', confirmHarnessSwitch: true,
    })
    ;[path, init] = call(2)
    expect(path).toBe('/v1/hosts/host_1/bots/bot_nova')
    expect(init.body).toBe(JSON.stringify({ harness: 'antigravity', providerId: '', confirmHarnessSwitch: true }))
    expect(switched.session).toEqual(session)
  })

  it('deletes a bot and manages its chats', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { deleted: true }))
    await deleteBot('host_1', 'bot_nova')
    expect(call(0)[0]).toBe('/v1/hosts/host_1/bots/bot_nova')
    expect(call(0)[1].method).toBe('DELETE')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { sessions: [], truncated: false }))
    await listBotChats('host_1', 'bot_nova')
    expect(call(1)[0]).toBe('/v1/hosts/host_1/bots/bot_nova/chats')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { session: { id: 'ses_home' }, warnings: null }))
    await ensureBotHomeChat('host_1', 'bot_nova')
    expect(call(2)[0]).toBe('/v1/hosts/host_1/bots/bot_nova/chats/home')
    expect(call(2)[1].method).toBe('POST')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { session: { id: 'ses_fresh' }, warnings: null }))
    await startFreshBotChat('host_1', 'bot_nova')
    expect(call(3)[0]).toBe('/v1/hosts/host_1/bots/bot_nova/chats/fresh')
    expect(call(3)[1].method).toBe('POST')
  })
})
