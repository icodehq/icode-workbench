import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addBotGroupMember,
  botGroupFileMediaPath,
  botGroupImagePreviewPath,
  botGroupMemberFileMediaPath,
  createBotGroup,
  createBotGroupPost,
  deleteBotGroup,
  deleteGroupAttachment,
  getBotGroup,
  getBotGroupFileIndex,
  getBotGroupItems,
  getBotGroupTranscript,
  getBotGroupTurnRows,
  listBotGroupFiles,
  listBotGroupMemberFiles,
  listBotGroups,
  readBotGroupFile,
  removeBotGroupMember,
  renameBotGroup,
  respondBotGroupRequest,
  retryBotGroupTurn,
  stopBotGroup,
  updateBotGroup,
  uploadGroupAttachment,
} from './groups'
import { createGroupEventsTicket } from './ws-tickets'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('groups api', () => {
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

  function call(index: number): [string, RequestInit] {
    return fetchMock.mock.calls[index] as [string, RequestInit]
  }

  it('lists, creates, gets, renames and deletes rooms', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { groups: [] }))
    await listBotGroups('host/one')
    expect(call(0)[0]).toBe('/v1/hosts/host%2Fone/groups')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { group: { id: 'grp_1' } }))
    await createBotGroup('hst_1', {
      name: 'Release room',
      members: [{ hostId: 'hst_1', botId: 'bot_nova' }],
      replyMode: { kind: 'bot', botId: 'bot_nova' },
    })
    expect(call(1)[0]).toBe('/v1/hosts/hst_1/groups')
    expect(call(1)[1].method).toBe('POST')
    expect(JSON.parse(String(call(1)[1].body))).toEqual({
      name: 'Release room',
      members: [{ hostId: 'hst_1', botId: 'bot_nova' }],
      replyMode: { kind: 'bot', botId: 'bot_nova' },
    })
    expect((call(1)[1].headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { group: { id: 'grp_1' } }))
    await getBotGroup('grp/1')
    expect(call(2)[0]).toBe('/v1/groups/grp%2F1')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { group: { id: 'grp_1' } }))
    await renameBotGroup('grp_1', 'New name')
    expect(call(3)[1].method).toBe('PATCH')
    expect(JSON.parse(String(call(3)[1].body))).toEqual({ name: 'New name' })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { deleted: true }))
    await deleteBotGroup('grp_1')
    expect(call(4)[0]).toBe('/v1/groups/grp_1')
    expect(call(4)[1].method).toBe('DELETE')
  })

  it('updates reply mode with PATCH', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { group: { id: 'grp_1' } }))
    await updateBotGroup('grp_1', { replyMode: { kind: 'all' } })
    expect(call(0)[0]).toBe('/v1/groups/grp_1')
    expect(call(0)[1].method).toBe('PATCH')
    expect(JSON.parse(String(call(0)[1].body))).toEqual({ replyMode: { kind: 'all' } })
  })

  it('posts, retries, stops, manages members and responds to requests', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { group: { id: 'grp_1' } })))
    await createBotGroupPost('grp_1', 'Hello @Nova')
    expect(call(0)[0]).toBe('/v1/groups/grp_1/posts')
    expect(JSON.parse(String(call(0)[1].body))).toEqual({ text: 'Hello @Nova' })

    await retryBotGroupTurn('grp_1', 'gturn_1')
    expect(call(1)[0]).toBe('/v1/groups/grp_1/turns/gturn_1/retry')

    await stopBotGroup('grp_1')
    expect(call(2)[0]).toBe('/v1/groups/grp_1/stop')

    await addBotGroupMember('grp_1', 'hst_1', 'bot_nova')
    expect(JSON.parse(String(call(3)[1].body))).toEqual({ hostId: 'hst_1', botId: 'bot_nova' })

    await removeBotGroupMember('grp_1', 'gmem_1')
    expect(call(4)[0]).toBe('/v1/groups/grp_1/members/gmem_1')
    expect(call(4)[1].method).toBe('DELETE')

    await respondBotGroupRequest('grp_1', 'req_1', { decision: 'allow' })
    expect(call(5)[0]).toBe('/v1/groups/grp_1/requests/req_1/respond')
    expect(JSON.parse(String(call(5)[1].body))).toEqual({ decision: 'allow' })
  })

  it('posts with attachment ids, uploads raw images and deletes attachments', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { group: { id: 'grp_1' } })))
    await createBotGroupPost('grp_1', 'Look', ['gatt_1'])
    expect(call(0)[0]).toBe('/v1/groups/grp_1/posts')
    expect(JSON.parse(String(call(0)[1].body))).toEqual({
      text: 'Look',
      attachments: ['gatt_1'],
    })
    await createBotGroupPost('grp_1', 'Plain')
    expect(JSON.parse(String(call(1)[1].body))).toEqual({ text: 'Plain' })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      attachment: {
        attachmentId: 'gatt_1', name: 'shot.png', mime: 'image/png', size: 4,
        path: '.icode/attachments/gatt_1-shot.png', createdAt: '2026-01-01T00:00:00.000Z',
      },
    }))
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'shot.png', { type: 'image/png' })
    const uploaded = await uploadGroupAttachment('grp/1', file)
    expect(call(2)[0]).toBe('/v1/groups/grp%2F1/attachments?name=shot.png')
    expect(call(2)[1].method).toBe('POST')
    expect(call(2)[1].body).toBe(file)
    expect((call(2)[1].headers as Headers).get('Content-Type')).toBe('image/png')
    expect(uploaded.attachment.attachmentId).toBe('gatt_1')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    await deleteGroupAttachment('grp_1', 'gatt_1')
    expect(call(3)[0]).toBe('/v1/groups/grp_1/attachments/gatt_1')
    expect(call(3)[1].method).toBe('DELETE')
  })

  it('reads room and member files and builds preview URLs', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { path: '', entries: [], truncated: false })))
    await listBotGroupFiles('grp_1', 'notes', { limit: 50, sort: 'name' })
    expect(call(0)[0]).toBe('/v1/groups/grp_1/files?path=notes&sort=name&limit=50')

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { path: 'notes/a.md', data: '# A', size: 3, binary: false, tooLarge: false })))
    await readBotGroupFile('grp_1', 'notes/a.md')
    expect(call(1)[0]).toBe('/v1/groups/grp_1/file?path=notes%2Fa.md')

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { path: '', entries: [], truncated: false })))
    await listBotGroupMemberFiles('grp_1', 'gmem_1', '')
    expect(call(2)[0]).toBe('/v1/groups/grp_1/members/gmem_1/files')

    expect(botGroupImagePreviewPath('grp_1', 'plot.png', 'etag'))
      .toBe('/v1/groups/grp_1/file/preview?path=plot.png&v=etag')
    expect(botGroupFileMediaPath('grp_1', 'clips/demo.mp4', 'etag'))
      .toBe('/v1/groups/grp_1/file/media?path=clips%2Fdemo.mp4&v=etag')
    expect(botGroupMemberFileMediaPath('grp_1', 'gmem_1', 'clips/voice.mp3'))
      .toBe('/v1/groups/grp_1/members/gmem_1/file/media?path=clips%2Fvoice.mp3')
  })

  it('requests a group-events ticket without a host id', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ticket: 'ws_groups', expiresAt: '2026-01-01T00:00:30Z' }))
    await createGroupEventsTicket()
    expect(call(0)[0]).toBe('/v1/ws-tickets')
    expect(JSON.parse(String(call(0)[1].body))).toEqual({ purpose: 'group-events' })
  })

  it('loads the room shell, transcript pages, turn rows, file index and items', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { group: { id: 'grp_1' } }))
    await getBotGroup('grp_1', { shell: true })
    expect(call(0)[0]).toBe('/v1/groups/grp_1?shell=1')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { posts: [], hasEarlier: false }))
    await getBotGroupTranscript('grp/1', { beforeSequence: 40, limit: 20 })
    expect(call(1)[0]).toBe('/v1/groups/grp%2F1/transcript?beforeSequence=40&limit=20')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { posts: [], hasEarlier: false }))
    await getBotGroupTranscript('grp_1')
    expect(call(2)[0]).toBe('/v1/groups/grp_1/transcript')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { turnId: 'gturn_1', frozen: null }))
    await getBotGroupTurnRows('grp_1', 'gturn/1')
    expect(call(3)[0]).toBe('/v1/groups/grp_1/turns/gturn%2F1/rows')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { files: [], hasMore: false }))
    await getBotGroupFileIndex('grp_1', { offset: 20, limit: 10 })
    expect(call(4)[0]).toBe('/v1/groups/grp_1/file-index?offset=20&limit=10')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { workers: [], recent: [] }))
    await getBotGroupItems('grp_1')
    expect(call(5)[0]).toBe('/v1/groups/grp_1/items')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { workers: [], recent: [] }))
    await getBotGroupItems('grp_1', { memberId: 'gmem_nova' })
    expect(call(6)[0]).toBe('/v1/groups/grp_1/items?memberId=gmem_nova')
  })
})
