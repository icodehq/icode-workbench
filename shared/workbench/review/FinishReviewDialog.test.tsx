import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@shared/client/types/session'
import type { ReviewThread } from '@shared/client/types/review'
import { FinishReviewDialog } from './FinishReviewDialog'
import { resetReviewStoreForTests } from './review-store'

const identity = { hostId: 'hst_1', worktreeId: 'wt_1' }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    worktreeId: 'wt_1',
    title: `Session ${id}`,
    kind: 'terminal',
    harness: 'claude',
    providerId: '',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function thread(): ReviewThread {
  return {
    id: 'rvt_1',
    worktreeId: 'wt_1',
    filePath: 'src/auth/session.ts',
    side: 'new',
    line: 42,
    excerpt: 'const token = await refresh()',
    scope: 'unstaged',
    createdAt: 1,
    updatedAt: 1,
    comments: [{
      id: 'rvc_1',
      body: 'Handle a missing refresh token',
      createdAt: 1,
      updatedAt: 1,
    }],
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, 10))
  await new Promise((resolve) => window.setTimeout(resolve, 10))
}

describe('FinishReviewDialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetReviewStoreForTests()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  async function renderDialog(props: Partial<Parameters<typeof FinishReviewDialog>[0]> = {}) {
    const onClose = vi.fn()
    const onSent = vi.fn()
    await act(async () => {
      root.render(createElement(FinishReviewDialog, {
        open: true,
        identity,
        threads: [thread()],
        onClose,
        onSent,
        ...props,
      }))
      await flush()
    })
    return { onClose, onSent }
  }

  function clickButton(label: string): void {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((element) => element.textContent?.trim() === label)
    if (!button) throw new Error(`button not found: ${label}`)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  it('sends one prompt to the selected chat session and marks comments sent', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> | undefined }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, body })
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({
          sessions: [
            session('ses_chat', { kind: 'chat', harness: 'claude', title: 'Fix token refresh' }),
            session('ses_busy', { harness: 'codex', activity: {
              state: 'working', toolName: null, unread: false, outcome: null, since: 5,
              source: 'hook', prompt: null, message: null, attentionKind: null, subagents: [],
            } }),
          ],
          truncated: false,
        })
      }
      if (url.endsWith('/sessions/ses_chat/prompt')) {
        return jsonResponse({ turnId: 'turn_1', queued: false })
      }
      if (url.endsWith('/review/mark-sent')) {
        return jsonResponse({
          threads: [{
            ...thread(),
            comments: [{
              ...thread().comments[0]!,
              sentAt: 99,
              sentToSessionId: 'ses_chat',
              sentToLabel: 'Claude Code',
            }],
          }],
        })
      }
      return jsonResponse({ error: { code: 'not_found', message: 'unexpected' } }, 404)
    }))

    const { onClose, onSent } = await renderDialog({ preferredSessionId: 'ses_chat' })
    const text = document.body.textContent ?? ''
    expect(text).toContain('Finish review')
    expect(text).toContain('Claude Code')
    expect(text).toContain('Fix token refresh')
    expect(text).toContain('1 comment in 1 file')
    expect(text).toContain('Handle a missing refresh token')

    await act(async () => {
      clickButton('Request changes')
      await flush()
    })

    const promptRequest = requests.find((entry) => entry.url.endsWith('/sessions/ses_chat/prompt'))
    expect(promptRequest).toBeDefined()
    expect(promptRequest?.body).toMatchObject({
      attachments: [],
      delivery: 'queue-if-active',
    })
    const prompt = String(promptRequest?.body?.text)
    expect(prompt).toContain('File: src/auth/session.ts')
    expect(prompt).toContain('Line: 42')
    expect(prompt).toContain('User comment: "Handle a missing refresh token"')

    const sentRequest = requests.find((entry) => entry.url.endsWith('/review/mark-sent'))
    expect(sentRequest?.body).toMatchObject({
      commentIds: ['rvc_1'],
      sessionId: 'ses_chat',
      label: 'Claude Code',
    })
    expect(onSent).toHaveBeenCalledWith(expect.objectContaining({
      queued: false,
      target: expect.objectContaining({ session: expect.objectContaining({ id: 'ses_chat' }) }),
    }))
    expect(onClose).toHaveBeenCalled()
  })

  it('delivers a terminal prompt and leaves notes pending on a partial paste', async () => {
    let markSentCount = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({
          sessions: [session('ses_term', { harness: 'codex', title: 'Fix token refresh' })],
          truncated: false,
        })
      }
      if (url.endsWith('/terminal/prompt')) {
        return jsonResponse({ status: 'partial', pasted: true, submitted: false, reason: 'agent_not_ready' })
      }
      if (url.endsWith('/review/mark-sent')) {
        markSentCount += 1
        return jsonResponse({ threads: [] })
      }
      return jsonResponse({}, 404)
    }))

    const { onClose, onSent } = await renderDialog()
    expect(document.body.textContent).toContain('Codex')
    await act(async () => {
      clickButton('Request changes')
      await flush()
    })
    expect(document.body.textContent).toContain('pasted into Codex, but not submitted')
    expect(markSentCount).toBe(0)
    expect(onSent).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    const requestButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((element) => element.textContent?.trim() === 'Request changes')
    expect(requestButton?.disabled).toBe(false)
  })

  it('delivers a terminal prompt and marks comments sent', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> | undefined }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>
      requests.push({ url, body })
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({
          sessions: [session('ses_term', { harness: 'claude', title: 'Fix token refresh' })],
          truncated: false,
        })
      }
      if (url.endsWith('/terminal/prompt')) {
        return jsonResponse({ status: 'sent', pasted: true, submitted: true })
      }
      if (url.endsWith('/review/mark-sent')) {
        return jsonResponse({ threads: [thread()] })
      }
      return jsonResponse({}, 404)
    }))

    const { onClose, onSent } = await renderDialog()
    await act(async () => {
      clickButton('Request changes')
      await flush()
    })
    const promptRequest = requests.find((entry) => entry.url.endsWith('/sessions/ses_term/terminal/prompt'))
    expect(promptRequest?.body?.text).toContain('User comment: "Handle a missing refresh token"')
    expect(onSent).toHaveBeenCalledWith(expect.objectContaining({
      queued: false,
      target: expect.objectContaining({
        kind: 'terminal',
        session: expect.objectContaining({ id: 'ses_term' }),
      }),
    }))
    expect(onClose).toHaveBeenCalled()
  })

  it('warns when delivery succeeded but saving the sent state failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({
          sessions: [session('ses_term', { harness: 'claude', title: 'Fix token refresh' })],
          truncated: false,
        })
      }
      if (url.endsWith('/terminal/prompt')) {
        return jsonResponse({ status: 'sent', pasted: true, submitted: true })
      }
      if (url.endsWith('/review/mark-sent')) {
        return jsonResponse({ error: { code: 'internal', message: 'disk full' } }, 500)
      }
      if (url.endsWith('/review')) return jsonResponse({ threads: [thread()], views: [] })
      return jsonResponse({}, 404)
    }))

    const { onClose, onSent } = await renderDialog()
    await act(async () => {
      clickButton('Request changes')
      await flush()
    })
    expect(document.body.textContent).toContain('review state could not be saved')
    expect(onSent).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    const requestButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((element) => element.textContent?.trim() === 'Request changes')
    expect(requestButton?.disabled).toBe(true)
  })

  it('disables sending when the worktree has no live agent', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/hosts/hst_1/sessions?worktreeId=wt_1')) {
        return jsonResponse({ sessions: [session('ses_dead', { state: 'exited' })], truncated: false })
      }
      return jsonResponse({}, 404)
    }))

    await renderDialog()
    expect(document.body.textContent).toContain('No running agent in this worktree.')
    const requestButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((element) => element.textContent?.trim() === 'Request changes')
    expect(requestButton?.disabled).toBe(true)
  })
})
