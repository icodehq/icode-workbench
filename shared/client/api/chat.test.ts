import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelChatTurn,
  chatAttachmentPreviewPath,
  deleteChatAttachment,
  deleteQueuedChatPrompt,
  getChatHistory,
  handoffChatToTerminal,
  listChatAttachments,
  listChatCommands,
  listChatQueue,
  promptSession,
  queueChatPrompt,
  respondChatPermission,
  respondChatQuestion,
  resumeChatQueue,
  sendQueuedChatPrompt,
  stageChatFile,
  steerChat,
  steerQueuedChatPrompt,
  updateQueuedChatPrompt,
  uploadChatAttachment,
} from './chat'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('chat api', () => {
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

  it('sends a prompt to an encoded session route', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { turnId: 'trn_1' }))

    const result = await promptSession('host/one', 'ses/one', 'hello')

    expect(result.turnId).toBe('trn_1')
    expect(call()[0]).toBe('/v1/hosts/host%2Fone/sessions/ses%2Fone/prompt')
    expect(call()[1].method).toBe('POST')
    expect(call()[1].body).toBe(JSON.stringify({ text: 'hello', attachments: [] }))
    expect((call()[1].headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')

    await promptSession('host/one', 'ses/one', 'queued', [], { delivery: 'queue-if-active' })
    expect(call(1)[1].body).toBe(JSON.stringify({
      text: 'queued', attachments: [], delivery: 'queue-if-active',
    }))
  })

  it('cancels a turn and answers requests', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true }))

    await cancelChatTurn('h', 's', 't')
    await respondChatPermission('h', 's', 'perm_1', 'allow')
    await respondChatQuestion('h', 's', 'q_1', ['A'])

    expect(call(0)[0]).toBe('/v1/hosts/h/sessions/s/turns/t/cancel')
    expect(call(1)[0]).toBe('/v1/hosts/h/sessions/s/permissions')
    expect(call(1)[1].body).toBe(JSON.stringify({ requestId: 'perm_1', decision: 'allow' }))
    expect(call(2)[0]).toBe('/v1/hosts/h/sessions/s/questions')
    expect(call(2)[1].body).toBe(JSON.stringify({ requestId: 'q_1', answers: ['A'] }))
  })

  it('fetches history with a cursor', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      turns: [], items: [], requests: [], hasMore: false,
    }))

    const result = await getChatHistory('h', 's', { before: 42, limit: 20 })

    expect(result.hasMore).toBe(false)
    expect(call()[0]).toBe('/v1/hosts/h/sessions/s/chat/history?before=42&limit=20')
  })

  it('manages the host queue and steering routes', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, {
      queue: [{ queueId: 'que_1', position: 1, text: 'later', createdAt: '2026-01-01T00:00:00.000Z' }],
      queueId: 'que_1',
      ok: true,
    }))

    const listed = await listChatQueue('h', 's')
    expect(listed.queue[0].queueId).toBe('que_1')
    await queueChatPrompt('h', 's', 'later')
    await updateQueuedChatPrompt('h', 's', 'que_1', 'edited')
    await steerQueuedChatPrompt('h', 's', 'que_1')
    await deleteQueuedChatPrompt('h', 's', 'que_1')
    await steerChat('h', 's', 'more')
    await sendQueuedChatPrompt('h', 's', 'que_1')
    await resumeChatQueue('h', 's')

    expect(call(0)[0]).toBe('/v1/hosts/h/sessions/s/queue')
    expect(call(1)[0]).toBe('/v1/hosts/h/sessions/s/queue')
    expect(call(1)[1].body).toBe(JSON.stringify({ text: 'later', attachments: [] }))
    expect(call(2)[0]).toBe('/v1/hosts/h/sessions/s/queue/que_1')
    expect(call(2)[1].method).toBe('PATCH')
    expect(call(3)[0]).toBe('/v1/hosts/h/sessions/s/queue/que_1/steer')
    expect(call(4)[0]).toBe('/v1/hosts/h/sessions/s/queue/que_1')
    expect(call(4)[1].method).toBe('DELETE')
    expect(call(5)[0]).toBe('/v1/hosts/h/sessions/s/steer')
    expect(call(5)[1].body).toBe(JSON.stringify({ text: 'more' }))
    expect(call(6)[0]).toBe('/v1/hosts/h/sessions/s/queue/que_1/send')
    expect(call(7)[0]).toBe('/v1/hosts/h/sessions/s/queue/resume')
  })

  it('hands a chat off to a terminal session', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      session: { id: 'ses_terminal', kind: 'terminal', state: 'live' },
      warnings: null,
    }))
    const result = await handoffChatToTerminal('h', 's')
    expect(result.session.id).toBe('ses_terminal')
    expect(call()[0]).toBe('/v1/hosts/h/sessions/s/handoff/terminal')
    expect(call()[1].method).toBe('POST')
  })

  it('lists slash commands and skills', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      commands: [{ name: 'review', description: 'Review the diff', kind: 'command' }],
    }))
    const result = await listChatCommands('h', 's')
    expect(result.commands[0].name).toBe('review')
    expect(call()[0]).toBe('/v1/hosts/h/sessions/s/commands')
  })

  it('lists, uploads and deletes image attachments', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, {
      attachments: [{ attachmentId: 'att_1', name: 'shot.png', mime: 'image/png', size: 3, createdAt: '2026-01-01T00:00:00.000Z' }],
      attachment: { attachmentId: 'att_2', name: 'second shot.png', mime: 'image/png', size: 4, createdAt: '2026-01-01T00:00:00.000Z' },
      ok: true,
    }))
    const file = new File(['png'], 'second shot.png', { type: 'image/png' })

    const listed = await listChatAttachments('h', 's')
    expect(listed.attachments[0].attachmentId).toBe('att_1')
    const uploaded = await uploadChatAttachment('h', 's', file)
    expect(uploaded.attachment.attachmentId).toBe('att_2')
    await deleteChatAttachment('h', 's', 'att_1')

    expect(call(0)[0]).toBe('/v1/hosts/h/sessions/s/attachments')
    expect(call(1)[0]).toBe('/v1/hosts/h/sessions/s/attachments?name=second+shot.png')
    expect(call(1)[1].method).toBe('POST')
    expect((call(1)[1].headers as Headers).get('Content-Type')).toBe('image/png')
    expect(call(1)[1].body).toBe(file)
    expect(call(1)[1].method).not.toBe('GET')
    expect((call(1)[1].headers as Headers).get('X-CSRF-Token')).toBe('csrf-token')
    expect(call(2)[0]).toBe('/v1/hosts/h/sessions/s/attachments/att_1')
    expect(call(2)[1].method).toBe('DELETE')
  })

  it('builds an encoded attachment preview URL', () => {
    expect(chatAttachmentPreviewPath('host/one', 'ses one', 'att/1'))
      .toBe('/v1/hosts/host%2Fone/sessions/ses%20one/attachments/att%2F1/preview')
  })

  it('stages a picked file for a worktree reference', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      path: '.icode/drops/notes.txt', name: 'notes.txt', size: 4,
    }))
    const file = new File(['note'], 'notes.txt', { type: 'text/plain' })
    const staged = await stageChatFile('h', 's', file)

    expect(staged.path).toBe('.icode/drops/notes.txt')
    expect(call(0)[0]).toBe('/v1/hosts/h/sessions/s/staged-files?name=notes.txt')
    expect(call(0)[1].method).toBe('POST')
    expect((call(0)[1].headers as Headers).get('Content-Type')).toBe('text/plain')
    expect(call(0)[1].body).toBe(file)
  })
})
