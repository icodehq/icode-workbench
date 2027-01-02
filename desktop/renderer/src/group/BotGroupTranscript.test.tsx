import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupReceipt, BotGroupTurn } from '@shared/client/types/group'
import { EMPTY_CHAT_STATE } from '@shared/chat/types'
import { BotGroupTranscript, pinSelectedRows, selectionRowRange } from './BotGroupTranscript'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function turn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: 'gturn_1', postId: 'gpost_1', groupId: 'grp_1', memberId: 'gmem_nova',
    memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
    depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
    replyText: 'All done.', createdAt: '2026-12-01T10:00:00.000Z',
    startedAt: '2026-12-01T10:00:01.000Z', endedAt: '2026-12-01T10:00:13.000Z',
    updatedAt: '2026-12-01T10:00:13.000Z',
    ...overrides,
  }
}

function receipt(overrides: Partial<BotGroupReceipt> = {}): BotGroupReceipt {
  return {
    id: 'grct_1', postId: 'gpost_1', turnId: 'gturn_1', requestId: 'req_1',
    kind: 'approval', memberName: 'Nova', detail: 'pnpm build:release',
    decision: 'Allow once', actor: 'You', createdAt: '2026-12-01T10:00:10.000Z',
    ...overrides,
  }
}

async function flushDisclosure(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_1', hostName: 'Dev',
    hostOnline: true, folder: 'group-release-room',
    workspacePath: '/home/u/.icode/host/hst_1/bots/group-release-room',
    stopped: false, replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [{
      id: 'gmem_nova', botHostId: 'hst_1', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Dev', hostOnline: true,
      presence: 'idle', joinedAt: '2026-12-01T10:00:00.000Z',
    }],
    posts: [{
      id: 'gpost_1', groupId: 'grp_1', seq: 1,
      text: '@Nova prepare the notes',
      attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
      turns: [turn()], receipts: [],
    }],
    pendingRequests: [],
    ...overrides,
  }
}

async function renderTranscript(
  props: Partial<Parameters<typeof BotGroupTranscript>[0]> = {},
) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotGroupTranscript, {
      group: group(),
      optimisticPosts: [],
      retryingTurnId: null,
      onRetryTurn: vi.fn(),
      onStopTurn: vi.fn(),
      onReplyToTurn: vi.fn(),
      onOpenFileLink: vi.fn(),
      onRefuseFileLink: vi.fn(),
      ...props,
    }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  return container
}

describe('BotGroupTranscript', () => {
  it('extracts and pins selected row ranges for virtualized cross-row selection', () => {
    const root = document.createElement('div')
    const rowA = document.createElement('div')
    rowA.dataset.index = '3'
    const textA = document.createTextNode('alpha')
    rowA.appendChild(textA)
    const rowB = document.createElement('div')
    rowB.dataset.index = '7'
    const textB = document.createTextNode('beta')
    rowB.appendChild(textB)
    const outside = document.createElement('span')
    outside.textContent = 'outside'
    root.append(rowA, rowB)
    document.body.appendChild(root)
    try {
      expect(selectionRowRange(root, textB, textA, 10)).toEqual({ start: 3, end: 7 })
      expect(selectionRowRange(root, textA, null, 10)).toBeNull()
      expect(selectionRowRange(root, outside, textA, 10)).toBeNull()
      expect(selectionRowRange(root, textA, textA, 2)).toBeNull()
      expect(pinSelectedRows([2, 4], { start: 3, end: 7 }, 10)).toEqual([2, 3, 4, 5, 6, 7])
      expect(pinSelectedRows([2, 4], null, 10)).toEqual([2, 4])
      expect(pinSelectedRows([0], { start: 3, end: 7 }, 2)).toEqual([0])
    } finally {
      root.remove()
    }
  })

  it('keeps selected virtual rows mounted after scrolling away', async () => {
    const originalRect = Element.prototype.getBoundingClientRect
    const clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
      if (this instanceof HTMLElement && this.classList.contains('chat-scroll')) {
        return {
          x: 0, y: 0, top: 0, left: 0, width: 800, height: 600, right: 800, bottom: 600,
          toJSON: () => ({}),
        } as DOMRect
      }
      return originalRect.call(this)
    }
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('chat-scroll') ? 600 : 0
      },
    })
    const scroll = document.createElement('div')
    scroll.className = 'chat-scroll'
    document.body.appendChild(scroll)
    let scrollTop = 0
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    const posts = Array.from({ length: 40 }, (_, index) => ({
      id: `gpost_${index + 1}`, groupId: 'grp_1', seq: index + 1,
      text: `post ${index + 1}`, attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
      turns: [], receipts: [],
    }))
    let fakeSelection = {
      isCollapsed: true,
      rangeCount: 0,
      getRangeAt: () => { throw new Error('no range') },
    }
    const selectionSpy = vi.spyOn(window, 'getSelection').mockImplementation(
      () => fakeSelection as unknown as Selection,
    )
    const textIn = (element: Element | null): Node | null => {
      if (element === null) return null
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      return walker.nextNode()
    }
    try {
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      await act(async () => {
        root?.render(createElement(BotGroupTranscript, {
          group: group({ posts }),
          optimisticPosts: [],
          retryingTurnId: null,
          scrollElement: scroll,
          onRetryTurn: vi.fn(),
          onStopTurn: vi.fn(),
          onReplyToTurn: vi.fn(),
          onOpenFileLink: vi.fn(),
          onRefuseFileLink: vi.fn(),
        }))
      })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-index]'))
      expect(rows.length).toBeGreaterThan(4)
      const selected = rows.slice(0, 2)
      const firstIndex = Number(selected[0]?.dataset.index)
      const lastIndex = Number(selected[1]?.dataset.index)
      const startText = textIn(selected[0] ?? null)
      const endText = textIn(selected[1] ?? null)
      expect(startText).not.toBeNull()
      expect(endText).not.toBeNull()
      fakeSelection = {
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => ({ startContainer: startText!, endContainer: endText! }),
      } as unknown as typeof fakeSelection
      await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
      await act(async () => {
        scroll.scrollTop = 2500
        scroll.dispatchEvent(new Event('scroll'))
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(container.querySelector(`[data-index="${firstIndex}"]`)).not.toBeNull()
      expect(container.querySelector(`[data-index="${lastIndex}"]`)).not.toBeNull()
      fakeSelection = { isCollapsed: true, rangeCount: 0, getRangeAt: () => { throw new Error('no range') } }
      await act(async () => {
        document.dispatchEvent(new Event('selectionchange'))
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      expect(container.querySelector(`[data-index="${firstIndex}"]`)).toBeNull()
    } finally {
      selectionSpy.mockRestore()
      Element.prototype.getBoundingClientRect = originalRect
      if (clientHeightDescriptor !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor)
      }
      scroll.remove()
    }
  })

  it('renders owner mentions as chips and reply markdown file links as links', async () => {
    const onOpenFileLink = vi.fn()
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1,
        text: 'Hi @Nova and `@Nova` inside code',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({ replyText: 'See `notes/tag-check.md` and @everyone for details.' })],
        receipts: [],
      }],
    })
    const host = await renderTranscript({ group: groupValue, onOpenFileLink })
    const chips = Array.from(host.querySelectorAll('.group-mention'))
    expect(chips.map((chip) => chip.textContent)).toEqual(['@Nova'])
    expect(host.textContent).toContain('@Nova` inside code')
    expect(host.textContent).toContain('Replied · 12s')
    const link = host.querySelector<HTMLButtonElement>('button.chat-file-link')
    expect(link?.textContent).toBe('notes/tag-check.md')
    await act(async () => { link?.click() })
    expect(onOpenFileLink).toHaveBeenCalledWith('notes/tag-check.md', 'gmem_nova')
  })

  it('shows hand-off attribution and renders receipts inside their turn card', async () => {
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1,
        text: '@Nova start',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [
          turn(),
          turn({
            id: 'gturn_2', memberName: 'Patch', memberId: 'gmem_patch',
            parentTurnId: 'gturn_1', parentMemberName: 'Nova', handoff: true, depth: 1,
            status: 'queued', replyText: '', triggerKind: 'handoff',
          }),
        ],
        receipts: [{
          id: 'grct_1', postId: 'gpost_1', turnId: 'gturn_1', requestId: 'req_1',
          kind: 'approval', memberName: 'Forge', detail: 'pnpm build:release',
          decision: 'Allow once', actor: 'You', createdAt: '2026-12-01T10:00:10.000Z',
        }],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    expect(host.textContent).toContain('Hand-off from Nova')
    const turnCard = host.querySelector<HTMLElement>('article[data-turn-id="gturn_1"]')
    expect(turnCard).not.toBeNull()
    const line = turnCard?.querySelector<HTMLElement>('.chat-receipt[data-receipt-id="grct_1"]')
    expect(line).not.toBeNull()
    expect(line?.textContent).toContain('Approval')
    expect(line?.textContent).toContain('pnpm build:release')
    expect(line?.textContent).toContain('Allow once')
    expect(line?.textContent).toContain('You')
    expect(line?.textContent).not.toContain('Forge approval')
    expect(host.querySelector('.group-request-receipts')).toBeNull()
    expect(host.textContent).toContain('Queued')
  })

  it('projects live seat rows and shows actual hand-off targets', async () => {
    const running = turn({
      id: 'gturn_stream', status: 'running', replyText: '', streamingText: 'Partial plan text',
      hostTurnId: 'trn_live', operationId: 'trn_live', sessionId: 'ses_nova',
      startedAt: '2026-12-01T10:00:10.000Z', endedAt: undefined,
    })
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova plan',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [
          running,
          turn({ id: 'gturn_done', memberName: 'Nova', replyText: 'Done.', handoffTo: ['Patch'] }),
        ],
        receipts: [],
      }],
    })
    const seatState = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready' as const,
      turns: [{
        turnId: 'trn_live', state: 'streaming' as const, prompt: '',
        startedAt: '2026-12-01T10:00:10.000Z', endedAt: null,
      }],
      streaming: { trn_live: 'Partial plan text' },
    }
    const host = await renderTranscript({
      group: groupValue,
      seats: new Map([['gmem_nova', {
        memberId: 'gmem_nova', state: seatState, viewModel: null, session: null, harness: null,
      }]]),
    })
    expect(host.querySelector('.group-turn-rows .chat-assistant')?.textContent).toContain('Partial')
    expect(host.textContent).toContain('Working…')
    const handoff = host.querySelector('[data-group-handoff-to]')
    expect(handoff?.textContent).toContain('Handed off to Patch')
    expect(handoff?.getAttribute('data-group-handoff-to')).toBe('Patch')
  })

  it('uses the room workspace root for shared file path rows', async () => {
    const root = '/home/u/.icode/host/hst_1/bots/group-release-room'
    const raw = `${root}/notes/plan.md`
    const seatState = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready' as const,
      turns: [{
        turnId: 'trn_1', state: 'completed' as const, prompt: '',
        startedAt: '2026-12-01T10:00:01.000Z', endedAt: '2026-12-01T10:00:13.000Z',
      }],
      items: [{
        id: 'file:f1', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: { toolCallId: 'f1', path: raw, diff: '-a\n+b', additions: 1, deletions: 0 },
        createdAt: 1, updatedAt: 1,
      }],
    }
    const host = await renderTranscript({
      group: group({
        posts: [{
          id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova prepare the notes',
          attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
          turns: [turn({ operationId: 'trn_1', hostTurnId: 'trn_1' })], receipts: [],
        }],
      }),
      seats: new Map([['gmem_nova', {
        memberId: 'gmem_nova', state: seatState, viewModel: null, session: null, harness: null,
      }]]),
    })
    const row = host.querySelector<HTMLElement>('.chat-turn-diff-file')
    expect(row?.getAttribute('data-turn-diff-path')).toBe(raw)
    expect(row?.querySelector('.chat-path-dir')?.textContent).toBe('notes/')
    expect(row?.querySelector('.chat-path-name')?.textContent).toBe('plan.md')
    expect(row?.querySelector('.file-path')?.getAttribute('title')).toBe(`notes/plan.md\n${raw}`)
  })

  it('shows linked workers as cards with open and stop actions', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T10:00:20.000Z'))
    const onOpenWorker = vi.fn()
    const onStopWorker = vi.fn()
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Forge build the prototype',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({
          memberName: 'Forge', memberId: 'gmem_forge',
          workers: [
            {
              id: 'wrk_1', title: 'IT-003 prototype', status: 'running',
              branch: 'icode/it-003-composer-prototype', placement: 'existing',
              hostId: 'hst_1', repoId: 'repo_1',
              worktreeId: 'wt_1', sessionId: 'ses_1', botHostId: 'hst_1', botId: 'bot_forge',
              createdAt: '2026-12-01T10:00:00.000Z',
            },
            {
              id: 'wrk_2', title: 'IT-003 checks', status: 'failed', error: 'model crashed',
              createdAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:00:10.000Z',
            },
          ],
        })],
        receipts: [],
      }],
    })
    const host = await renderTranscript({ group: groupValue, onOpenWorker, onStopWorker })
    const running = host.querySelector('[data-group-worker="wrk_1"]')
    expect(running?.getAttribute('data-group-worker-status')).toBe('running')
    expect(running?.textContent).toContain('IT-003 prototype')
    expect(running?.textContent).toContain('Working')
    expect(running?.textContent).toContain('in worktree icode/it-003-composer-prototype')
    expect(running?.textContent).toContain('0m 20s')
    const open = running?.querySelector<HTMLButtonElement>('.group-turn-worker-main')
    expect(open?.disabled).toBe(false)
    await act(async () => { open?.click() })
    expect(onOpenWorker).toHaveBeenCalledWith(expect.objectContaining({ id: 'wrk_1' }))
    const stop = running?.querySelector<HTMLButtonElement>('button[aria-label="Stop worker IT-003 prototype"]')
    expect(stop).not.toBeNull()
    await act(async () => { stop?.click() })
    expect(onStopWorker).toHaveBeenCalledWith(expect.objectContaining({ id: 'wrk_1' }))
    const failed = host.querySelector('[data-group-worker="wrk_2"]')
    expect(failed?.textContent).toContain('model crashed')
    expect(failed?.querySelector('button[aria-label="Stop worker IT-003 checks"]')).toBeNull()
    vi.useRealTimers()
  })

  it('renders failed, waiting, cancelled and offline turn states with Retry', async () => {
    const onRetryTurn = vi.fn()
    const failed = turn({ id: 'gturn_fail', status: 'failed', error: 'model crashed', replyText: '' })
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova go',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [
          failed,
          turn({ id: 'gturn_wait', status: 'waiting', replyText: '', pendingRequest: { requestId: 'req_1', kind: 'permission' } }),
          turn({ id: 'gturn_cancel', status: 'cancelled', replyText: '', error: 'Stopped by you' }),
          turn({ id: 'gturn_host', status: 'waiting_host', replyText: '' }),
        ],
        receipts: [],
      }],
    })
    const host = await renderTranscript({ group: groupValue, onRetryTurn })
    expect(host.textContent).toContain('model crashed')
    expect(host.textContent).toContain('Waiting for approval')
    expect(host.textContent).toContain('Stopped by you')
    expect(host.textContent).toContain('Host offline — waiting to reconnect')
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Retry')
    expect(retry).toBeDefined()
    await act(async () => { retry?.click() })
    expect(onRetryTurn).toHaveBeenCalledWith(expect.objectContaining({ id: 'gturn_fail' }))
  })

  it('shows the empty room state and optimistic posts', async () => {
    const empty = await renderTranscript({ group: group({ posts: [] }) })
    expect(empty.textContent).toContain('Start the conversation in Release room')
    expect(empty.textContent).toContain('@Name')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const pending = await renderTranscript({
      group: group({ posts: [] }),
      optimisticPosts: [{ id: 'temp_1', text: '@Nova just posted', createdAt: '2026-12-01T10:00:00.000Z' }],
    })
    expect(pending.textContent).toContain('@Nova just posted')
    expect(pending.querySelector('.chat-pending')).not.toBeNull()
  })

  it('renders post image attachments with a preview dialog and optimistic previews', async () => {
    const groupValue = group({
      posts: [{
        id: 'gpost_img', groupId: 'grp_1', seq: 1, text: 'look at the screenshot',
        attachments: [{
          id: 'gatt_1', name: 'shot.png', mime: 'image/png', size: 123,
          path: '.icode/attachments/gatt_1-shot.png', createdAt: '2026-12-01T10:00:00.000Z',
        }],
        createdAt: '2026-12-01T10:00:00.000Z', turns: [turn()], receipts: [],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const image = host.querySelector<HTMLImageElement>('.chat-row-attachments img[alt="shot.png"]')
    expect(image).not.toBeNull()
    expect(image?.getAttribute('src'))
      .toBe('/v1/groups/grp_1/file/preview?path=.icode%2Fattachments%2Fgatt_1-shot.png')
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')
    expect(copy).not.toBeNull()
    const view = host.querySelector<HTMLButtonElement>('button[aria-label="View image: shot.png"]')
    expect(view).not.toBeNull()
    await act(async () => { view?.click() })
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('shot.png')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const optimistic = await renderTranscript({
      group: group({ posts: [] }),
      optimisticPosts: [{
        id: 'temp_1', text: '', createdAt: '2026-12-01T10:00:00.000Z',
        attachments: [{ id: 'gatt_2', name: 'pasted.png', mime: 'image/png', previewUrl: 'blob:pasted' }],
      }],
    })
    const pendingImage = optimistic.querySelector<HTMLImageElement>('.chat-pending img[alt="pasted.png"]')
    expect(pendingImage).not.toBeNull()
    expect(pendingImage?.getAttribute('src')).toBe('blob:pasted')
    expect(optimistic.querySelector('.chat-user-text')).toBeNull()
  })

  it('shows the unasked notice for posts that reached no bot', async () => {
    const host = await renderTranscript({
      group: group({
        posts: [{
          id: 'gpost_1', groupId: 'grp_1', seq: 1, text: 'nobody was mentioned',
          attachments: [], unasked: true, createdAt: '2026-12-01T10:00:00.000Z',
          turns: [], receipts: [],
        }],
      }),
    })
    const notice = host.querySelector('[data-group-unasked]')
    expect(notice?.textContent)
      .toBe('No bot was asked. Mention one with @Name or change Replies.')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const explicit = await renderTranscript({
      group: group({
        posts: [{
          id: 'gpost_2', groupId: 'grp_1', seq: 1, text: 'data still loading',
          attachments: [], unasked: false, createdAt: '2026-12-01T10:00:00.000Z',
          turns: [], receipts: [],
        }],
      }),
    })
    expect(explicit.querySelector('[data-group-unasked]')).toBeNull()
  })
})

describe('BotGroupTranscript bot-authored posts', () => {
  it('renders a bot-authored post with its author avatar, name, marker, and turns', async () => {
    const groupValue = group({
      members: [
        ...group().members,
        {
          id: 'gmem_scout', botHostId: 'hst_1', botId: 'bot_scout', name: 'Scout 8Q2K',
          role: 'Researcher', avatarShape: 'hex', avatarColor: 'cobalt',
          hostName: 'Dev', hostOnline: true, presence: 'idle',
          joinedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1,
        text: '@Scout 8Q2K inspect the room',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        author: { kind: 'bot', hostId: 'hst_1', botId: 'bot_nova', name: 'Nova' },
        turns: [turn({ memberName: 'Scout 8Q2K', memberId: 'gmem_scout', replyText: 'Looking now.' })],
        receipts: [],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const post = host.querySelector<HTMLElement>('[data-group-post-author="bot_nova"]')
    expect(post).not.toBeNull()
    expect(post?.getAttribute('aria-label')).toBe('Post from Nova')
    expect(post?.querySelector('.bot-avatar')).not.toBeNull()
    expect(post?.querySelector('.group-reply-name')?.textContent).toBe('Nova')
    expect(post?.querySelector('[data-group-post-bot-marker]')?.textContent).toBe('Bot')
    expect(post?.textContent).toContain('Scout 8Q2K')
    expect(post?.querySelector('.group-mention')?.textContent).toBe('@Scout 8Q2K')
    expect(post?.querySelector('.chat-user')).toBeNull()
    expect(host.querySelector('[aria-label="Reply from Scout 8Q2K"]')).not.toBeNull()
    expect(host.textContent).toContain('Looking now.')
  })

  it('keeps owner posts in the unchanged owner bubble', async () => {
    const host = await renderTranscript()
    expect(host.querySelector('[data-group-post-author]')).toBeNull()
    expect(host.querySelector('.chat-user .chat-user-text')?.textContent).toBe('@Nova prepare the notes')
    expect(host.querySelector('.chat-user [aria-label="Post from Nova"]')).toBeNull()
  })
})

describe('BotGroupTranscript receipts', () => {
  it('aggregates multiple receipts behind a collapsed summary and expands details inside the turn', async () => {
    const longDetail = `pnpm --filter @icode/desktop-renderer exec vitest run --reporter=verbose ${'x'.repeat(140)}`
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova run checks',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({ id: 'gturn_1' })],
        receipts: [
          receipt({ id: 'grct_a', turnId: 'gturn_1', detail: 'pnpm lint', decision: 'Allow for session' }),
          receipt({ id: 'grct_b', turnId: 'gturn_1', detail: longDetail, decision: 'Allow for session' }),
        ],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const card = host.querySelector<HTMLElement>('article[data-turn-id="gturn_1"]')!
    const area = card.querySelector<HTMLElement>('.group-receipts')
    expect(area?.getAttribute('aria-label')).toBe('Request receipts')
    const summary = area?.querySelector<HTMLButtonElement>('button.chat-disclosure-summary')
    expect(summary).not.toBeNull()
    expect(summary?.getAttribute('aria-expanded')).toBe('false')
    expect(summary?.textContent).toContain('2 approvals')
    expect(summary?.textContent).toContain('Allow for session')
    expect(summary?.textContent).toContain('You')
    expect(card.querySelectorAll('[data-receipt-id]')).toHaveLength(0)
    expect(card.textContent).not.toContain(longDetail)

    await act(async () => { summary?.click() })
    await flushDisclosure()
    expect(summary?.getAttribute('aria-expanded')).toBe('true')
    const details = Array.from(card.querySelectorAll<HTMLElement>('.group-receipt-list [data-receipt-id]'))
    expect(details.map((entry) => entry.getAttribute('data-receipt-id'))).toEqual(['grct_a', 'grct_b'])
    expect(details[0]?.textContent).toContain('Approval')
    expect(details[0]?.textContent).toContain('pnpm lint')
    expect(details[0]?.textContent).toContain('Allow for session')
    expect(details[1]?.textContent).toContain(longDetail)
    const longNode = details[1]?.querySelector<HTMLElement>('.group-receipt-detail')
    expect(longNode?.getAttribute('title')).toBe(longDetail)
    expect(longNode?.textContent).toBe(longDetail)

    await act(async () => { summary?.click() })
    expect(summary?.getAttribute('aria-expanded')).toBe('false')
  })

  it('uses a decision count when receipts in one turn have different decisions', async () => {
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova run checks',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({ id: 'gturn_1' })],
        receipts: [
          receipt({ id: 'grct_1', decision: 'Allow once' }),
          receipt({ id: 'grct_2', detail: 'rm -rf build', decision: 'Deny' }),
        ],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const summary = host.querySelector<HTMLElement>(
      'article[data-turn-id="gturn_1"] button.chat-disclosure-summary',
    )!
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(summary.textContent).toContain('2 approvals')
    expect(summary.textContent).toContain('2 decisions')
    expect(summary.textContent).not.toContain('Allow once')
    expect(summary.textContent).not.toContain('Deny')
    const summaryLine = summary.querySelector<HTMLElement>('.group-receipt-summary-line')
    expect(summaryLine?.getAttribute('data-tone')).toBe('error')
    const icon = summary.querySelector<HTMLElement>('.group-receipt-icon')
    expect(icon?.textContent).toBe('×')
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
  })

  it('falls back to the owning post block when a receipt turn is not rendered', async () => {
    const groupValue = group({
      posts: [
        {
          id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova first',
          attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
          turns: [turn({ id: 'gturn_1' })],
          receipts: [receipt({ id: 'grct_match', turnId: 'gturn_1', detail: 'pnpm test' })],
        },
        {
          id: 'gpost_2', groupId: 'grp_1', seq: 2, text: '@Nova second',
          attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
          turns: [turn({ id: 'gturn_2', postId: 'gpost_2' })],
          receipts: [receipt({
            id: 'grct_missing', postId: 'gpost_2', turnId: 'gturn_missing', detail: 'pnpm lint',
          })],
        },
      ],
    })
    const host = await renderTranscript({ group: groupValue })
    const card = host.querySelector<HTMLElement>('article[data-turn-id="gturn_1"]')!
    expect(card.querySelector('.chat-receipt[data-receipt-id="grct_match"]')).not.toBeNull()
    expect(host.querySelector('article[data-turn-id="gturn_2"] [data-receipt-id]')).toBeNull()
    const postBlocks = Array.from(host.querySelectorAll<HTMLElement>('[data-row-kind="post"]'))
    const secondPost = postBlocks[1]
    expect(secondPost).toBeDefined()
    const fallback = secondPost?.querySelector<HTMLElement>('.chat-receipt[data-receipt-id="grct_missing"]')
    expect(fallback).not.toBeNull()
    expect(fallback?.textContent).toContain('pnpm lint')
    expect(postBlocks[0]?.querySelector('[data-receipt-id="grct_missing"]')).toBeNull()
  })

  it('renders answer receipts with truncated detail titles and long answer titles', async () => {
    const longQuestion = 'Which release channel should the rollout target when both beta and stable are configured in the workspace?'
    const answer = 'stable-2026-12-01\nwith canary verification'
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova pick a release channel',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({ id: 'gturn_1' })],
        receipts: [receipt({
          id: 'grct_answer', kind: 'answer', detail: longQuestion, decision: answer,
        })],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const row = host.querySelector<HTMLElement>('.chat-receipt[data-receipt-id="grct_answer"]')!
    expect(row.textContent).toContain('Answer')
    expect(row.textContent).toContain(longQuestion)
    expect(row.textContent).toContain('stable-2026-12-01')
    expect(row.textContent).toContain('You')
    expect(row.getAttribute('data-tone')).toBe('success')
    const icon = row.querySelector<HTMLElement>('.group-receipt-icon')
    expect(icon?.textContent).toBe('✓')
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    const detail = row.querySelector<HTMLElement>('.group-receipt-detail')
    expect(detail?.getAttribute('title')).toBe(longQuestion)
    expect(detail?.classList.contains('min-w-0')).toBe(true)
    expect(detail?.classList.contains('truncate')).toBe(true)
    const decision = row.querySelector<HTMLElement>('.group-receipt-decision')
    expect(decision?.getAttribute('title')).toBe(answer)
    expect(decision?.textContent).toBe(answer)
    expect(decision?.classList.contains('min-w-0')).toBe(true)
    expect(decision?.classList.contains('truncate')).toBe(true)
  })

  it('marks denied approvals with error tone and icon', async () => {
    const groupValue = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova clean build',
        attachments: [], createdAt: '2026-12-01T10:00:00.000Z',
        turns: [turn({ id: 'gturn_1' })],
        receipts: [receipt({ id: 'grct_deny', detail: 'rm -rf dist', decision: 'Deny' })],
      }],
    })
    const host = await renderTranscript({ group: groupValue })
    const row = host.querySelector<HTMLElement>('.chat-receipt[data-receipt-id="grct_deny"]')!
    expect(row.textContent).toContain('Deny')
    expect(row.textContent).toContain('rm -rf dist')
    expect(row.getAttribute('data-tone')).toBe('error')
    const icon = row.querySelector<HTMLElement>('.group-receipt-icon')
    expect(icon?.textContent).toBe('×')
    expect(icon?.classList.contains('chat-receipt-icon-error')).toBe(true)
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
  })

  it('keeps the flat receipt CSS, wrapping expanded details, and virtual-row blur fixes', () => {
    const cssPath = [
      resolve(process.cwd(), '../../shared/bot/group.css'),
      resolve(process.cwd(), 'shared/bot/group.css'),
    ].find((candidate) => existsSync(candidate))
    expect(cssPath).toBeDefined()
    const css = readFileSync(cssPath ?? '', 'utf8')
    expect(css).not.toContain('.group-request-receipts')
    expect(css).toMatch(
      /\.group-receipt \.group-receipt-body \.group-receipt-detail,[\s\S]*?\{[^}]*overflow-wrap:\s*anywhere/,
    )
    expect(css).toMatch(
      /\.group-receipt\.is-compact \.group-receipt-detail,[\s\S]*?\{[^}]*white-space:\s*nowrap/,
    )
    expect(css).toMatch(/\.group-virtual-row \.bot-avatar\s*\{\s*isolation:\s*isolate;\s*\}/)
  })
})
