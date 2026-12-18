import { describe, expect, it, vi } from 'vitest'
import type { HostClient } from '../transport/host-client'
import {
  acknowledgeSession,
  createMobileChatApi,
  markSessionRead,
  previewSessionAttachment,
  uploadSessionAttachment,
} from './api'

function fakeClient() {
  const calls: Array<{ path: string; options: unknown }> = []
  const request = vi.fn(async (path: string, options?: unknown) => {
    calls.push({ path, options })
    if (path.endsWith('/acknowledge')) {
      return { session: { id: 'ses_1', worktreeId: 'wt_1', title: 'Fix', harness: 'claude', state: 'live', updatedAt: '' } }
    }
    if (path.includes('/attachments?')) {
      return { attachment: { attachmentId: 'att_1', name: 'shot photo.png', mime: 'image/png', size: 3, createdAt: '' } }
    }
    return {}
  })
  const requestBase64 = vi.fn(async () => ({ mime: 'image/png', base64: 'cG5n' }))
  return {
    client: { request, requestBase64 } as unknown as HostClient,
    calls,
    request,
    requestBase64,
  }
}

describe('mobile chat API adapter', () => {
  it('maps prompt, queue, request and cancel calls onto /m/v1 routes', async () => {
    const { client, calls } = fakeClient()
    const api = createMobileChatApi(client)
    await api.prompt('hst_1', 'ses_1', 'hello', ['att_1'], { delivery: 'queue-if-active' })
    await api.cancelTurn('hst_1', 'ses_1', 'trn_1')
    await api.respondPermission('hst_1', 'ses_1', 'req_1', 'always')
    await api.respondQuestion('hst_1', 'ses_1', 'req_2', ['master'])
    await api.listQueue('hst_1', 'ses_1')
    await api.steerQueued('hst_1', 'ses_1', 'que_1')
    await api.resumeQueue('hst_1', 'ses_1')
    await api.steer('hst_1', 'ses_1', 'nudge')
    expect(calls.map((entry) => entry.path)).toEqual([
      '/m/v1/hosts/hst_1/sessions/ses_1/prompt',
      '/m/v1/hosts/hst_1/sessions/ses_1/turns/trn_1/cancel',
      '/m/v1/hosts/hst_1/sessions/ses_1/permissions',
      '/m/v1/hosts/hst_1/sessions/ses_1/questions',
      '/m/v1/hosts/hst_1/sessions/ses_1/queue',
      '/m/v1/hosts/hst_1/sessions/ses_1/queue/que_1/steer',
      '/m/v1/hosts/hst_1/sessions/ses_1/queue/resume',
      '/m/v1/hosts/hst_1/sessions/ses_1/steer',
    ])
    expect(calls[0]?.options).toMatchObject({
      method: 'POST',
      body: { text: 'hello', attachments: ['att_1'], delivery: 'queue-if-active' },
    })
    expect(calls[2]?.options).toMatchObject({
      method: 'POST',
      body: { requestId: 'req_1', decision: 'always' },
    })
    expect(calls[3]?.options).toMatchObject({
      method: 'POST',
      body: { requestId: 'req_2', answers: ['master'] },
    })
  })

  it('maps read, acknowledge, attachment upload and preview', async () => {
    const { client, calls, requestBase64 } = fakeClient()
    expect((await markSessionRead(client, 'hst_1', 'ses_1')).cleared).toBeUndefined()
    const session = await acknowledgeSession(client, 'hst_1', 'ses_1')
    expect(session.id).toBe('ses_1')
    const upload = await uploadSessionAttachment(client, 'hst_1', 'ses_1', {
      name: 'shot photo.png',
      mime: 'image/png',
      base64: 'cG5n',
    })
    expect(upload.attachmentId).toBe('att_1')
    const preview = await previewSessionAttachment(client, 'hst_1', 'ses_1', 'att_1')
    expect(preview).toEqual({ mime: 'image/png', base64: 'cG5n' })
    expect(requestBase64).toHaveBeenCalledWith(
      '/m/v1/hosts/hst_1/sessions/ses_1/attachments/att_1/preview',
    )
    expect(calls.map((entry) => entry.path)).toEqual([
      '/m/v1/hosts/hst_1/sessions/ses_1/read',
      '/m/v1/hosts/hst_1/sessions/ses_1/acknowledge',
      '/m/v1/hosts/hst_1/sessions/ses_1/attachments?name=shot+photo.png',
    ])
    expect(calls[2]?.options).toMatchObject({
      method: 'POST',
      bodyBase64: 'cG5n',
      contentType: 'image/png',
    })
  })
})
