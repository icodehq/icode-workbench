import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  getChatHistory: vi.fn(),
  promptSession: vi.fn(),
  cancelChatTurn: vi.fn(),
  respondChatPermission: vi.fn(),
  respondChatQuestion: vi.fn(),
  listChatQueue: vi.fn(),
  queueChatPrompt: vi.fn(),
  updateQueuedChatPrompt: vi.fn(),
  deleteQueuedChatPrompt: vi.fn(),
  steerQueuedChatPrompt: vi.fn(),
  sendQueuedChatPrompt: vi.fn(),
  resumeChatQueue: vi.fn(),
  steerChat: vi.fn(),
  listChatAttachments: vi.fn(),
  listChatCommands: vi.fn(),
  uploadChatAttachment: vi.fn(),
  deleteChatAttachment: vi.fn(),
}))

vi.mock('@shared/client/api/chat', () => api)

import { ChatSessionStore } from './store'

beforeEach(() => {
  api.getChatHistory.mockResolvedValue({
    turns: [],
    items: [],
    requests: [],
    hasMore: false,
  })
  api.promptSession.mockResolvedValue({ turnId: 'trn_2' })
  api.cancelChatTurn.mockResolvedValue({ ok: true })
  api.respondChatPermission.mockResolvedValue({ ok: true })
  api.respondChatQuestion.mockResolvedValue({ ok: true })
  api.listChatQueue.mockResolvedValue({ queue: [] })
  api.queueChatPrompt.mockResolvedValue({ queueId: 'que_1' })
  api.updateQueuedChatPrompt.mockResolvedValue({ ok: true })
  api.deleteQueuedChatPrompt.mockResolvedValue({ ok: true })
  api.steerQueuedChatPrompt.mockResolvedValue({ ok: true })
  api.sendQueuedChatPrompt.mockResolvedValue({ turnId: 'trn_queued' })
  api.resumeChatQueue.mockResolvedValue({ started: true })
  api.steerChat.mockResolvedValue({ ok: true })
  api.listChatAttachments.mockResolvedValue({ attachments: [] })
  api.deleteChatAttachment.mockResolvedValue({ ok: true })
})

describe('ChatSessionStore', () => {
  it('hydrates history and applies live items, deltas and requests', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    expect(store.getSnapshot().phase).toBe('ready')

    store.applyEvents([
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 0, type: 'turn.started' },
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 0, type: 'message.delta', data: { text: 'Hel' } },
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 0, type: 'message.delta', data: { text: 'lo' } },
      {
        sessionId: 'ses_1', turnId: 'trn_1', ordinal: 4, type: 'message.completed',
        data: { messageId: 'm1', text: 'Hello' },
      },
      {
        sessionId: 'ses_1', turnId: 'trn_1', ordinal: 5, type: 'permission.requested',
        data: { requestId: 'req_1', title: 'Allow?' },
      },
    ])

    const state = store.getSnapshot()
    expect(state.streaming.trn_1).toBe('')
    expect(state.items).toEqual([expect.objectContaining({ id: 'message:m1', ordinal: 4, kind: 'message.completed' })])
    expect(state.requests).toEqual([expect.objectContaining({ requestId: 'req_1', state: 'pending' })])
    expect(state.turns[0]).toMatchObject({ turnId: 'trn_1', state: 'streaming' })
  })

  it('deduplicates a repeated durable event and resolves a request', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    store.applyEvents([
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 3, type: 'message.completed', data: { messageId: 'm1', text: 'One' } },
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 3, type: 'message.completed', data: { messageId: 'm1', text: 'One' } },
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 0, type: 'question.requested', data: { requestId: 'req_q', question: 'Pick' } },
      { sessionId: 'ses_1', turnId: 'trn_1', ordinal: 0, type: 'question.resolved', data: { requestId: 'req_q', answers: ['A'] } },
    ])
    const state = store.getSnapshot()
    expect(state.items.filter((item) => item.kind === 'message.completed')).toHaveLength(1)
    expect(state.requests[0]).toMatchObject({ requestId: 'req_q', state: 'answered' })
  })

  it('sends optimistically, updates the turn, and answers permissions', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    const turnId = await store.sendPrompt('hello')
    expect(turnId).toBe('trn_2')
    expect(store.getSnapshot().pending).toEqual([])
    expect(store.getSnapshot().turns[0]).toMatchObject({ turnId: 'trn_2', prompt: 'hello', state: 'pending' })

    store.applyEvents([
      { sessionId: 'ses_1', turnId: 'trn_2', ordinal: 1, type: 'turn.started' },
      { sessionId: 'ses_1', turnId: 'trn_2', ordinal: 0, type: 'permission.requested', data: { requestId: 'req_p', title: 'Allow?' } },
    ])
    await store.respondPermission('req_p', 'always')
    expect(api.respondChatPermission).toHaveBeenCalledWith('hst_1', 'ses_1', 'req_p', 'always')
    expect(store.getSnapshot().requests[0]).toMatchObject({ requestId: 'req_p', state: 'answered' })
  })

  it('applies queue events and host queue mutations', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    store.applyEvents([{
      sessionId: 'ses_1', ordinal: 0, type: 'queue.updated',
      data: {
        queue: [{ queueId: 'que_9', position: 1, text: 'later', createdAt: '2026-01-01T00:00:00.000Z' }],
        pause: { reason: 'stopped', at: '2026-01-01T00:00:00.000Z' },
      },
    }])
    expect(store.getSnapshot().queue).toEqual([expect.objectContaining({ queueId: 'que_9' })])
    expect(store.getSnapshot().queuePause).toMatchObject({ reason: 'stopped' })

    api.listChatQueue.mockResolvedValue({
      queue: [{ queueId: 'que_1', position: 1, text: 'next', createdAt: '2026-01-01T00:00:00.000Z' }],
      pause: { reason: 'failed', at: '2026-01-01T00:00:00.000Z' },
    })
    api.promptSession.mockResolvedValue({ queued: true, queueId: 'que_1' })
    await store.sendPrompt('next')
    expect(api.promptSession).toHaveBeenCalledWith('hst_1', 'ses_1', 'next', [], { delivery: 'queue-if-active' })
    expect(store.getSnapshot().queue[0]).toMatchObject({ queueId: 'que_1', text: 'next' })
    expect(store.getSnapshot().queuePause).toMatchObject({ reason: 'failed' })

    await store.steerQueued('que_1')
    expect(api.steerQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_1', 'que_1')
    await store.sendQueued('que_1')
    expect(api.sendQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_1', 'que_1')
    await store.resumeQueue()
    expect(api.resumeChatQueue).toHaveBeenCalledWith('hst_1', 'ses_1')
    await store.steerActive('more')
    expect(api.steerChat).toHaveBeenCalledWith('hst_1', 'ses_1', 'more')
  })

  it('restores attachments when a queued prompt is deleted', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    const attachment = {
      attachmentId: 'att_q', name: 'queued.png', mime: 'image/png', size: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    api.uploadChatAttachment.mockResolvedValue({ attachment })
    await store.uploadAttachment(new File(['png'], 'queued.png', { type: 'image/png' }))
    api.promptSession.mockResolvedValue({ queued: true, queueId: 'que_1' })
    await store.sendPrompt('with image', ['att_q'])
    expect(store.getSnapshot().attachments).toHaveLength(0)

    api.listChatAttachments.mockResolvedValue({ attachments: [attachment] })
    await store.deleteQueued('que_1')
    expect(api.deleteQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_1', 'que_1')
    expect(store.getSnapshot().attachments).toEqual([attachment])
  })

  it('stages, sends and clears image attachments', async () => {
    const store = new ChatSessionStore('hst_1', 'ses_1')
    await store.reload()
    const file = new File(['png'], 'shot.png', { type: 'image/png' })
    api.uploadChatAttachment.mockResolvedValue({
      attachment: { attachmentId: 'att_1', name: 'shot.png', mime: 'image/png', size: 3, createdAt: '2026-01-01T00:00:00.000Z' },
    })
    await store.uploadAttachment(file)
    expect(api.uploadChatAttachment).toHaveBeenCalledWith('hst_1', 'ses_1', file)
    expect(store.getSnapshot().attachments).toHaveLength(1)

    await store.sendPrompt('look', ['att_1'])
    expect(api.promptSession).toHaveBeenCalledWith('hst_1', 'ses_1', 'look', ['att_1'], { delivery: 'queue-if-active' })
    expect(store.getSnapshot().attachments).toHaveLength(0)
    expect(store.getSnapshot().turns.at(-1)).toMatchObject({
      prompt: 'look',
      attachments: ['shot.png'],
      attachmentRefs: [{ attachmentId: 'att_1', name: 'shot.png', mime: 'image/png', size: 3 }],
      state: 'pending',
    })

    api.uploadChatAttachment.mockResolvedValue({
      attachment: { attachmentId: 'att_2', name: 'second.png', mime: 'image/png', size: 3, createdAt: '2026-01-01T00:00:00.000Z' },
    })
    await store.uploadAttachment(new File(['png'], 'second.png', { type: 'image/png' }))
    await store.deleteAttachment('att_2')
    expect(api.deleteChatAttachment).toHaveBeenCalledWith('hst_1', 'ses_1', 'att_2')
    expect(store.getSnapshot().attachments).toHaveLength(0)
  })
})
