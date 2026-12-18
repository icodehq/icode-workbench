import { describe, expect, it } from 'vitest'
import type { HttpRequest, HttpResponse } from '../transport/types'
import {
  DEMO_FINGERPRINT,
  DEMO_HOST,
  handleDemoRequest,
  openDemoSocket,
} from './demo'

function call(
  method: string,
  path: string,
  options: { body?: unknown; bodyBase64?: string; contentType?: string } = {},
): { status: number; json: any; raw: HttpResponse } {
  const headers: Record<string, string> = {}
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  if (options.contentType !== undefined) headers['content-type'] = options.contentType
  const request: HttpRequest = {
    url: `https://${DEMO_HOST}:6768${path}`,
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    ...(options.bodyBase64 === undefined ? {} : { bodyBase64: options.bodyBase64 }),
    fingerprint: DEMO_FINGERPRINT,
  }
  const raw = handleDemoRequest(request)
  let parsed: unknown = null
  if (raw.status !== 200 || raw.headers['content-type'] === 'application/json') {
    try {
      parsed = JSON.parse(raw.body)
    } catch {
      parsed = null
    }
  }
  return { status: raw.status, json: parsed, raw }
}

describe('demo preview backend', () => {
  it('serves attention-bearing sessions and seeded chat history', () => {
    const sessions = call('GET', '/m/v1/hosts/hst_wsl/sessions')
    const list = sessions.json.sessions as Array<{ id: string; activity: { attentionKind: string | null } }>
    const permission = list.find((session) => session.id === 'ses_2')
    expect(permission?.activity.attentionKind).toBe('permission')
    const history = call('GET', '/m/v1/hosts/hst_wsl/sessions/ses_2/chat/history')
    expect(history.json.requests[0]).toMatchObject({
      requestId: 'req_perm_1',
      kind: 'permission',
      state: 'pending',
    })
    expect(history.json.turns[0].state).toBe('waiting_input')
  })

  it('streams permission resolution events and updates the session', async () => {
    const frames: any[] = []
    const close = openDemoSocket(`wss://${DEMO_HOST}:6768/m/v1/hosts/hst_wsl/events?ticket=t`, {
      onMessage: (data) => frames.push(JSON.parse(data)),
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    try {
      const result = call('POST', '/m/v1/hosts/hst_wsl/sessions/ses_2/permissions', {
        body: { requestId: 'req_perm_1', decision: 'allow' },
      })
      expect(result.status).toBe(200)
      await new Promise((resolve) => setTimeout(resolve, 15))
      const kinds = frames
        .filter((frame) => frame.type === 'event')
        .map((frame) => frame.payload.kind)
      expect(kinds).toContain('chat.event')
      expect(kinds).toContain('session.activity')
      const chatEvents = frames
        .filter((frame) => frame.type === 'event' && frame.payload.kind === 'chat.event')
        .flatMap((frame) => frame.payload.chat as Array<{ type: string; data: { requestId?: string } }>)
      expect(chatEvents.some((event) => event.type === 'permission.resolved' && event.data.requestId === 'req_perm_1')).toBe(true)
      const history = call('GET', '/m/v1/hosts/hst_wsl/sessions/ses_2/chat/history')
      expect(history.json.requests[0].state).toBe('answered')
      const session = call('GET', '/m/v1/hosts/hst_wsl/sessions/ses_2')
      expect(session.json.session.activity.attentionKind).toBeNull()
    } finally {
      close()
    }
  })

  it('answers questions and clears unread state', () => {
    const result = call('POST', '/m/v1/hosts/hst_wsl/sessions/ses_3/questions', {
      body: { requestId: 'req_q_1', answers: ['release/0.79'] },
    })
    expect(result.status).toBe(200)
    const history = call('GET', '/m/v1/hosts/hst_wsl/sessions/ses_3/chat/history')
    expect(history.json.requests[0]).toMatchObject({
      state: 'answered',
      response: { requestId: 'req_q_1', answers: ['release/0.79'] },
    })
    const read = call('POST', '/m/v1/hosts/hst_local/sessions/ses_4/read')
    expect(read.json.cleared).toBe(true)
    const session = call('GET', '/m/v1/hosts/hst_local/sessions/ses_4')
    expect(session.json.session.activity.unread).toBe(false)
    const ack = call('POST', '/m/v1/hosts/hst_local/sessions/ses_5/acknowledge')
    expect(ack.json.session.attentionAcked).toBe(true)
  })

  it('uploads, lists, previews and deletes attachments', () => {
    const upload = call('POST', '/m/v1/hosts/hst_local/sessions/ses_1/attachments?name=shot.png', {
      bodyBase64: 'cG5n',
      contentType: 'image/png',
    })
    expect(upload.status).toBe(200)
    const attachment = upload.json.attachment as { attachmentId: string; name: string; mime: string; size: number }
    expect(attachment).toMatchObject({ name: 'shot.png', mime: 'image/png', size: 3 })
    const list = call('GET', '/m/v1/hosts/hst_local/sessions/ses_1/attachments')
    expect((list.json.attachments as Array<{ attachmentId: string }>).some((entry) => entry.attachmentId === attachment.attachmentId)).toBe(true)
    const preview = call('GET', `/m/v1/hosts/hst_local/sessions/ses_1/attachments/${attachment.attachmentId}/preview`)
    expect(preview.raw.headers['content-type']).toBe('image/png')
    expect(preview.raw.bodyBase64).toBe('cG5n')
    const removed = call('DELETE', `/m/v1/hosts/hst_local/sessions/ses_1/attachments/${attachment.attachmentId}`)
    expect(removed.json.ok).toBe(true)
  })

  it('starts turns, queues follow-ups while active, and cancels', () => {
    const prompt = call('POST', '/m/v1/hosts/hst_local/sessions/ses_1/prompt', {
      body: { text: 'Summarize the change', attachments: [], delivery: 'queue-if-active' },
    })
    expect(prompt.status).toBe(200)
    const turnId = prompt.json.turnId as string
    expect(turnId).toMatch(/^trn_demo_/u)
    const queued = call('POST', '/m/v1/hosts/hst_local/sessions/ses_1/prompt', {
      body: { text: 'Follow up', attachments: [], delivery: 'queue-if-active' },
    })
    expect(queued.json).toMatchObject({ queued: true })
    const queue = call('GET', '/m/v1/hosts/hst_local/sessions/ses_1/queue')
    expect(queue.json.queue).toHaveLength(1)
    const cancel = call('POST', `/m/v1/hosts/hst_local/sessions/ses_1/turns/${turnId}/cancel`)
    expect(cancel.json.ok).toBe(true)
    const paused = call('GET', '/m/v1/hosts/hst_local/sessions/ses_1/queue')
    expect(paused.json.pause).toMatchObject({ reason: 'stopped' })
    const resume = call('POST', '/m/v1/hosts/hst_local/sessions/ses_1/queue/resume')
    expect(resume.json.started).toBe(true)
    const history = call('GET', '/m/v1/hosts/hst_local/sessions/ses_1/chat/history')
    const streaming = (history.json.turns as Array<{ turnId: string; state: string }>)
      .find((turn) => turn.state === 'streaming')
    expect(streaming).toBeDefined()
    if (streaming !== undefined) {
      call('POST', `/m/v1/hosts/hst_local/sessions/ses_1/turns/${streaming.turnId}/cancel`)
    }
  })

  it('serves workbench files, git changes and the terminal demo socket', async () => {
    const base = '/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix'
    const listing = call('GET', `${base}/files?path=src/checkout`)
    expect((listing.json.entries as Array<{ name: string }>).map((entry) => entry.name)).toContain('controller.ts')
    const file = call('GET', `${base}/file?path=src/checkout/controller.ts`)
    expect(file.json.data).toContain('checkout')
    const preview = call('GET', `${base}/file/preview?path=assets/logo.png`)
    expect(preview.raw.headers['content-type']).toBe('image/png')
    expect(preview.raw.bodyBase64).toBeTruthy()
    const status = call('POST', `${base}/git/status`, { body: { includeStats: true } })
    expect(status.json.branch).toBe('fix/checkout-race')
    expect((status.json.unstaged as unknown[]).length).toBe(2)
    expect((status.json.untracked as unknown[]).length).toBe(1)
    const diff = call('POST', `${base}/git/diff`, {
      body: { path: 'src/checkout/controller.ts', scope: 'unstaged' },
    })
    expect(diff.json.patch).toContain('badRequest')
    const log = call('POST', `${base}/git/log`, { body: { limit: 5 } })
    expect(log.json.commits).toHaveLength(1)

    const frames: any[] = []
    let control: { send: (data: string) => void; close: () => void } | null = null
    const close = openDemoSocket(`wss://${DEMO_HOST}:6768/m/v1/hosts/hst_wsl/sessions/ses_2/terminal?ticket=t`, {
      onReady: (socket) => { control = socket },
      onMessage: (data) => frames.push(JSON.parse(data)),
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(control).not.toBeNull()
    expect(frames.map((frame) => frame.type)).toEqual(['attached', 'snapshot', 'snapshotDone'])
    control!.send(JSON.stringify({ type: 'lease' }))
    control!.send(JSON.stringify({ type: 'input', dataB64: btoa('ls\r') }))
    expect(frames.some((frame) => frame.type === 'lease' && frame.acquired === true)).toBe(true)
    const echoed = frames
      .filter((frame) => frame.type === 'data')
      .map((frame) => atob(frame.dataB64))
      .join('')
    expect(echoed).toContain('ls\r\n')
    close()
  })
})
