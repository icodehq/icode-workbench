import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BotGroup,
  BotGroupFileEntry,
  BotGroupItems,
  BotGroupMember,
  BotGroupPost,
  BotGroupQueuedTurn,
  BotGroupTurn,
} from '@shared/client/types/group'
import type { Session } from '@shared/client/types/session'

const groupsApi = vi.hoisted(() => ({
  getBotGroup: vi.fn(),
  getBotGroupTranscript: vi.fn(),
  getBotGroupTurnRows: vi.fn(),
  getBotGroupFileIndex: vi.fn(),
  getBotGroupItems: vi.fn(),
  createGroupFileSource: vi.fn(),
  createGroupMemberFileSource: vi.fn(),
  removeBotGroupMember: vi.fn(),
  respondBotGroupRequest: vi.fn(),
  retryBotGroupTurn: vi.fn(),
  stopBotGroup: vi.fn(),
  createBotGroupPost: vi.fn(),
  addBotGroupMember: vi.fn(),
  updateBotGroup: vi.fn(),
  uploadGroupAttachment: vi.fn(),
  deleteGroupAttachment: vi.fn(),
  deleteBotGroupQueuedTurn: vi.fn(),
  resumeBotGroupQueue: vi.fn(),
  sendBotGroupTurnNow: vi.fn(),
  steerBotGroupTurn: vi.fn(),
  updateBotGroupQueuedTurn: vi.fn(),
  botGroupImagePreviewPath: vi.fn((groupId: string, path: string) =>
    `/v1/groups/${encodeURIComponent(groupId)}/file/preview?path=${encodeURIComponent(path)}`),
}))
const workersApi = vi.hoisted(() => ({ stopBotWorker: vi.fn() }))
const sessionApi = vi.hoisted(() => ({ getSession: vi.fn(), updateSession: vi.fn() }))
const harnessApi = vi.hoisted(() => ({ listHarnesses: vi.fn() }))
const chatApi = vi.hoisted(() => ({
  getChatHistory: vi.fn(),
  getSubagentChatHistory: vi.fn(),
  listChatQueue: vi.fn(),
  listChatAttachments: vi.fn(),
  promptSession: vi.fn(),
  cancelChatTurn: vi.fn(),
  respondChatPermission: vi.fn(),
  respondChatQuestion: vi.fn(),
  deleteChatAttachment: vi.fn(),
  deleteQueuedChatPrompt: vi.fn(),
  listChatCommands: vi.fn(),
  resumeChatQueue: vi.fn(),
  sendQueuedChatPrompt: vi.fn(),
  steerChat: vi.fn(),
  steerQueuedChatPrompt: vi.fn(),
  stopBackgroundTask: vi.fn(),
  updateQueuedChatPrompt: vi.fn(),
  uploadChatAttachment: vi.fn(),
  chatAttachmentPreviewPath: vi.fn(() => ''),
}))
const eventsState = vi.hoisted(() => ({
  connected: true,
  options: null as null | {
    onGroupChanged: (groupId: string) => void
    onGroupsChanged: () => void
    onSync: () => void
  },
}))

vi.mock('@shared/client/api/groups', () => groupsApi)
vi.mock('@shared/client/api/workers', () => workersApi)
vi.mock('@shared/client/api/sessions', () => sessionApi)
vi.mock('@shared/client/api/harnesses', () => harnessApi)
vi.mock('@shared/client/api/chat', () => chatApi)
vi.mock('./use-group-events', () => ({
  useGroupEvents: (options: NonNullable<typeof eventsState.options>) => {
    eventsState.options = options
    return eventsState.connected
  },
}))

import { disposeChatSessionStore } from '@shared/chat/registry'
import { resetChatPacedText } from '@shared/session/chat/use-chat-paced-text'
import { resetChatDisclosures } from '@shared/session/chat/chat-disclosure-store'
import { BotGroupWorkspace } from './BotGroupWorkspace'
import { BOT_WORKSPACE_STATE_STORAGE_KEY } from '../bot-workspace-state'

const GROUP_ID = 'grp_refresh'
const STAMP = '2026-12-01T10:00:00.000Z'
const STAMP_END = '2026-12-01T10:00:12.000Z'
const SESSION_IDS = ['ses_nova', 'ses_patch'] as const

const NOVA: BotGroupMember = {
  id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
  avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
  sessionId: 'ses_nova', joinedAt: STAMP,
}
const PATCH: BotGroupMember = {
  id: 'gmem_patch', botHostId: 'hst_local', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
  avatarShape: 'hex', avatarColor: 'cobalt', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
  sessionId: 'ses_patch', joinedAt: STAMP,
}

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  for (const id of SESSION_IDS) disposeChatSessionStore('hst_local', id)
  vi.useRealTimers()
})

function makeTurn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: 'gturn_1', postId: 'gpost_1', groupId: GROUP_ID, memberId: NOVA.id,
    memberName: NOVA.name, memberRole: NOVA.role, avatarShape: NOVA.avatarShape,
    avatarColor: NOVA.avatarColor, depth: 0, attempt: 1, status: 'completed',
    triggerKind: 'mention', operationId: 'trn_1', hostTurnId: 'trn_1', sessionId: NOVA.sessionId,
    replyText: 'Reply', createdAt: STAMP, startedAt: STAMP, endedAt: STAMP_END,
    updatedAt: STAMP_END,
    ...overrides,
  }
}

function makePost(seq: number, turns: BotGroupTurn[] = [], text?: string): BotGroupPost {
  return {
    id: `gpost_${seq}`, groupId: GROUP_ID, seq, text: text ?? `@Nova post ${seq}`,
    attachments: [], createdAt: STAMP, turns, receipts: [],
  }
}

function makeGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: GROUP_ID, name: 'Refresh room', hostId: 'hst_local', hostName: 'Ubuntu WSL',
    hostOnline: true, folder: 'group-refresh-room',
    workspacePath: '/home/u/.icode/host/hst_local/bots/group-refresh-room',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 2,
    createdAt: STAMP, updatedAt: STAMP,
    members: [NOVA, PATCH], posts: [], pendingRequests: [],
    ...overrides,
  }
}

function shellOf(group: BotGroup): BotGroup {
  const copy: BotGroup = { ...group, posts: [] }
  delete copy.hasEarlier
  delete copy.beforeSequence
  return copy
}

function makeSession(id: string): Session {
  return {
    id, worktreeId: 'wt_1', title: id, kind: 'chat', harness: 'claude',
    providerId: '', permissionMode: 'ask', state: 'live', exitCode: null,
    exitRequested: false, error: null, resumeAvailable: false,
    createdAt: STAMP, updatedAt: STAMP,
  }
}

async function renderWorkspace(g: BotGroup): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotGroupWorkspace, {
      groupId: g.id,
      localHostId: 'hst_local',
      entries: [],
      hosts: [],
      onOpenBotChat: vi.fn(),
      onRequestRename: vi.fn(),
      onRequestDelete: vi.fn(),
      onBackToWorkbench: vi.fn(),
    }))
  })
  await flush()
  return container
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms))
    await Promise.resolve()
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    await Promise.resolve()
  })
}

function sidebarTab(host: HTMLElement, label: string): HTMLButtonElement {
  const tab = Array.from(
    host.querySelectorAll<HTMLButtonElement>('aside[aria-label="Group sidebar"] [role="tab"]'),
  ).find((entry) => entry.textContent?.includes(label))
  if (tab === undefined) throw new Error(`sidebar tab not found: ${label}`)
  return tab
}

function turnCard(host: HTMLElement, turnId: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`article[data-turn-id="${turnId}"]`)
}

beforeEach(() => {
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
  for (const fn of Object.values(groupsApi)) fn.mockReset()
  for (const fn of Object.values(workersApi)) fn.mockReset()
  for (const fn of Object.values(sessionApi)) fn.mockReset()
  for (const fn of Object.values(harnessApi)) fn.mockReset()
  for (const fn of Object.values(chatApi)) fn.mockReset()
  eventsState.options = null
  eventsState.connected = true
  resetChatPacedText()
  resetChatDisclosures()
  groupsApi.createGroupFileSource.mockImplementation(() => ({
    key: `group:${GROUP_ID}`,
    list: vi.fn().mockResolvedValue({ path: '', entries: [], truncated: false }),
    read: vi.fn().mockRejectedValue(new Error('unused')),
    previewPath: vi.fn(() => ''),
  }))
  groupsApi.createGroupMemberFileSource.mockImplementation(() => ({
    key: 'member',
    list: vi.fn().mockResolvedValue({ path: '', entries: [], truncated: false }),
    read: vi.fn().mockRejectedValue(new Error('unused')),
    previewPath: vi.fn(() => ''),
  }))
  groupsApi.botGroupImagePreviewPath.mockImplementation((groupId: string, path: string) =>
    `/v1/groups/${encodeURIComponent(groupId)}/file/preview?path=${encodeURIComponent(path)}`)
  groupsApi.getBotGroupTranscript.mockResolvedValue({ posts: [], hasEarlier: false })
  groupsApi.getBotGroupTurnRows.mockResolvedValue({ frozen: null })
  groupsApi.getBotGroupFileIndex.mockResolvedValue({ files: [], hasMore: false })
  groupsApi.getBotGroupItems.mockResolvedValue({ workers: [], recent: [] })
  sessionApi.getSession.mockImplementation((_hostId: string, id: string) =>
    Promise.resolve({ session: makeSession(id) }))
  harnessApi.listHarnesses.mockResolvedValue({
    harnesses: [{
      id: 'claude', label: 'Claude', group: 'primary', status: 'available',
      capabilities: {
        hook: false, program: false, title: false, plugin: false, chat: true,
        chatSteer: true, chatPermissionModes: ['ask'],
      },
    }],
  })
  chatApi.listChatQueue.mockResolvedValue({ queue: [], pause: null })
  chatApi.listChatAttachments.mockResolvedValue({ attachments: [] })
  chatApi.getSubagentChatHistory.mockResolvedValue({ items: [], hasMore: false })
  chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
})

interface EarlierFixture {
  group: () => BotGroup
  transcriptCalls: Array<{ beforeSequence?: number; limit?: number }>
  roomCalls: () => number
  publish: (post: BotGroupPost, queue: BotGroupQueuedTurn[], version: string) => void
}

function installEarlierFixture(): EarlierFixture {
  let oldPost: BotGroupPost = makePost(1, [
    makeTurn({
      id: 'gturn_old', postId: 'gpost_1', status: 'queued', operationId: undefined,
      hostTurnId: undefined, replyText: '', startedAt: undefined, endedAt: undefined,
      updatedAt: STAMP,
    }),
  ], '@Nova old queued post')
  const newTurn = makeTurn({ id: 'gturn_new', postId: 'gpost_3', replyText: 'New reply' })
  const latestPosts = [makePost(2, []), makePost(3, [newTurn])]
  let queue: BotGroupQueuedTurn[] = [{
    turn: oldPost.turns[0]!, postSeq: 1, postSummary: '@Nova old queued post',
  }]
  let version = 'v1'
  const transcriptCalls: Array<{ beforeSequence?: number; limit?: number }> = []
  let roomCalls = 0
  const currentGroup = (): BotGroup => makeGroup({
    posts: latestPosts,
    hasEarlier: true,
    beforeSequence: 2,
    queue,
    activeTurns: [],
    transcriptVersion: version,
    latestPostSeq: 3,
  })
  groupsApi.getBotGroup.mockImplementation(() => {
    roomCalls += 1
    return Promise.resolve({ group: currentGroup() })
  })
  groupsApi.getBotGroupTranscript.mockImplementation((_groupId: string, opts: { beforeSequence?: number; limit?: number } = {}) => {
    transcriptCalls.push({ ...opts })
    if (opts.beforeSequence === 2) {
      return Promise.resolve({ posts: [oldPost], hasEarlier: false, beforeSequence: 1 })
    }
    return Promise.resolve({ posts: [], hasEarlier: false })
  })
  return {
    group: currentGroup,
    transcriptCalls,
    roomCalls: () => roomCalls,
    publish: (next: BotGroupPost, nextQueue: BotGroupQueuedTurn[], nextVersion: string) => {
      oldPost = next
      queue = nextQueue
      version = nextVersion
    },
  }
}

function renderedPostSeqs(host: HTMLElement): number[] {
  const seqs: number[] = []
  for (const row of host.querySelectorAll<HTMLElement>('[data-virtual-row="post"]')) {
    const match = /server post (\d+)\./u.exec(row.textContent ?? '')
    if (match !== null) seqs.push(Number(match[1]))
  }
  return seqs
}

function expectContinuous(seqs: number[]): void {
  expect(seqs.length).toBeGreaterThan(0)
  for (let index = 1; index < seqs.length; index += 1) {
    expect(seqs[index]).toBe((seqs[index - 1] ?? 0) + 1)
  }
}

function installPagedRoom(initialCount: number) {
  let nextSeq = initialCount
  let version = 1
  let fullCalls = 0
  const serverPosts: BotGroupPost[] = Array.from({ length: initialCount }, (_, index) => (
    makePost(index + 1, [], `server post ${index + 1}.`)
  ))
  const pageBefore = (cursor?: number, limit = 40) => {
    const eligible = serverPosts
      .filter((post) => cursor === undefined || post.seq < cursor)
      .sort((left, right) => left.seq - right.seq)
    const selected = eligible.slice(-limit)
    return {
      posts: selected.slice(),
      hasEarlier: eligible.length > selected.length,
      ...(selected[0] === undefined ? {} : { beforeSequence: selected[0].seq }),
    }
  }
  const currentGroup = (): BotGroup => {
    const page = pageBefore()
    return makeGroup({
      posts: page.posts,
      hasEarlier: page.hasEarlier,
      ...(page.beforeSequence === undefined ? {} : { beforeSequence: page.beforeSequence }),
      transcriptVersion: `gap-v${version}`,
      latestPostSeq: nextSeq,
    })
  }
  groupsApi.getBotGroup.mockImplementation((_groupId: string, options?: { shell?: boolean }) => {
    if (options?.shell === true) return Promise.resolve({ group: shellOf(currentGroup()) })
    fullCalls += 1
    return Promise.resolve({ group: currentGroup() })
  })
  const transcriptCalls: Array<{ beforeSequence?: number; limit?: number }> = []
  groupsApi.getBotGroupTranscript.mockImplementation((_groupId: string, options: { beforeSequence?: number; limit?: number } = {}) => {
    transcriptCalls.push({ ...options })
    return Promise.resolve(pageBefore(options.beforeSequence, options.limit ?? 40))
  })
  return {
    addPosts(count: number) {
      for (let index = 0; index < count; index += 1) {
        nextSeq += 1
        serverPosts.push(makePost(nextSeq, [], `server post ${nextSeq}.`))
      }
      version += 1
    },
    currentGroup,
    fullCalls: () => fullCalls,
    transcriptCalls,
  }
}

async function clickLoadEarlier(host: HTMLElement): Promise<void> {
  const button = host.querySelector<HTMLButtonElement>('[data-group-load-earlier] button')
  expect(button).not.toBeNull()
  await act(async () => { button?.click() })
  await flush()
}

describe('BotGroupWorkspace refresh', () => {
  it('refreshes loaded earlier pages after coalesced group.changed without resetting history or scroll', async () => {
    const fixture = installEarlierFixture()
    const host = await renderWorkspace(fixture.group())
    const scroll = host.querySelector<HTMLDivElement>('.chat-scroll')!
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => 1000 })
    await act(async () => {
      scroll.scrollTop = 200
      scroll.dispatchEvent(new Event('scroll'))
    })
    await flush()
    expect(scroll.scrollTop).toBe(200)

    const earlierButton = host.querySelector<HTMLButtonElement>('[data-group-load-earlier] button')
    expect(earlierButton?.textContent).toContain('Load earlier messages')
    await act(async () => { earlierButton?.click() })
    await flush()
    expect(turnCard(host, 'gturn_old')?.getAttribute('data-group-turn-state')).toBe('queued')
    const unchangedCard = turnCard(host, 'gturn_new')
    expect(unchangedCard).not.toBeNull()

    const updatedOldPost = makePost(1, [
      makeTurn({
        id: 'gturn_old', postId: 'gpost_1', status: 'completed', outcome: 'completed',
        replyText: 'Old reply refreshed',
        workers: [{
          id: 'wrk_old', title: 'Old worker', status: 'completed', branch: 'icode/wrk_old',
          hostId: 'hst_local', repoId: 'repo_1', worktreeId: 'wt_old', sessionId: 'ses_old',
          botHostId: 'hst_local', botId: 'bot_nova', createdAt: STAMP, updatedAt: STAMP_END,
        }],
        updatedAt: STAMP_END,
      }),
    ], '@Nova old queued post')
    fixture.publish(updatedOldPost, [], 'v2')

    const transcriptCallsBefore = fixture.transcriptCalls.length
    await act(async () => {
      eventsState.options?.onGroupChanged(GROUP_ID)
      eventsState.options?.onGroupChanged(GROUP_ID)
      eventsState.options?.onGroupChanged(GROUP_ID)
    })
    await flush(450)

    expect(fixture.roomCalls()).toBe(2)
    expect(fixture.transcriptCalls.length).toBe(transcriptCallsBefore + 1)
    expect(fixture.transcriptCalls.at(-1)?.beforeSequence).toBe(2)
    const refreshed = turnCard(host, 'gturn_old')
    expect(refreshed?.getAttribute('data-group-turn-state')).toBe('completed')
    expect(refreshed?.textContent).toContain('Old reply refreshed')
    expect(host.querySelector('[data-group-worker="wrk_old"]')?.textContent).toContain('Old worker')
    expect(turnCard(host, 'gturn_new')).toBe(unchangedCard)
    expect(host.querySelector('article[data-turn-id="gturn_old"]')).not.toBeNull()
    expect(host.querySelector('article[data-turn-id="gturn_new"]')).not.toBeNull()
    expect(host.querySelector('[data-group-queue-count]')).toBeNull()
    expect(scroll.scrollTop).toBe(200)
  })

  it('updates an old queued turn after a queue mutation and keeps loaded history', async () => {
    const fixture = installEarlierFixture()
    const host = await renderWorkspace(fixture.group())
    const scroll = host.querySelector<HTMLDivElement>('.chat-scroll')!
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => 1000 })
    await act(async () => {
      scroll.scrollTop = 200
      scroll.dispatchEvent(new Event('scroll'))
    })
    await flush()
    const earlierButton = host.querySelector<HTMLButtonElement>('[data-group-load-earlier] button')
    await act(async () => { earlierButton?.click() })
    await flush()
    expect(turnCard(host, 'gturn_old')?.getAttribute('data-group-turn-state')).toBe('queued')

    const removedPost = makePost(1, [
      makeTurn({
        id: 'gturn_old', postId: 'gpost_1', status: 'queued', operationId: undefined,
        hostTurnId: undefined, replyText: '', startedAt: undefined, endedAt: undefined,
        queueRemoved: true, outcome: 'removed_queue', updatedAt: STAMP_END,
      }),
    ], '@Nova old queued post')
    groupsApi.deleteBotGroupQueuedTurn.mockImplementation(() => {
      fixture.publish(removedPost, [], 'v2')
      return Promise.resolve({ group: fixture.group() })
    })
    const deleteButton = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[data-group-queue-count] .chat-queue-actions button'),
    ).find((button) => button.textContent?.trim() === 'Delete')
    expect(deleteButton).toBeDefined()
    const transcriptCallsBefore = fixture.transcriptCalls.length
    await act(async () => { deleteButton?.click() })
    await flush(400)
    expect(groupsApi.deleteBotGroupQueuedTurn).toHaveBeenCalledWith(GROUP_ID, 'gturn_old')
    expect(fixture.transcriptCalls.length).toBe(transcriptCallsBefore + 1)
    const refreshed = turnCard(host, 'gturn_old')
    expect(refreshed?.getAttribute('data-group-turn-state')).toBe('removed_queue')
    expect(refreshed?.textContent).toContain('Removed from queue')
    expect(host.querySelector('article[data-turn-id="gturn_new"]')).not.toBeNull()
    expect(host.querySelector('[data-group-queue-count]')).toBeNull()
    expect(scroll.scrollTop).toBe(200)
  })

  it('converges the transcript from shell-only fallback polls after a lost group.changed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const initialTurn = makeTurn({
      id: 'gturn_live', postId: 'gpost_1', status: 'running', replyText: '',
      startedAt: STAMP, endedAt: undefined, updatedAt: STAMP,
    })
    let posts = [makePost(1, [initialTurn], '@Nova live')]
    let activeTurns = [{ turn: initialTurn, postSeq: 1 }]
    let version = 'v1'
    let latestSeq = 1
    let fullCalls = 0
    let shellCalls = 0
    const buildFull = (): BotGroup => makeGroup({
      posts, hasEarlier: false, beforeSequence: 1, queue: [], activeTurns,
      transcriptVersion: version, latestPostSeq: latestSeq,
    })
    groupsApi.getBotGroup.mockImplementation((_groupId: string, options?: { shell?: boolean }) => {
      if (options?.shell === true) {
        shellCalls += 1
        return Promise.resolve({ group: shellOf(buildFull()) })
      }
      fullCalls += 1
      return Promise.resolve({ group: buildFull() })
    })
    const host = await renderWorkspace(buildFull())
    await advance(30)
    expect(fullCalls).toBe(1)
    expect(shellCalls).toBe(0)
    expect(turnCard(host, 'gturn_live')?.getAttribute('data-group-turn-state')).toBe('working')

    const completed = makeTurn({
      id: 'gturn_live', postId: 'gpost_1', status: 'completed', outcome: 'completed',
      replyText: 'Recovered reply', updatedAt: STAMP_END, endedAt: STAMP_END,
    })
    const newPost = makePost(2, [], '@Nova recovered new post')
    posts = [makePost(1, [completed], '@Nova live'), newPost]
    activeTurns = []
    version = 'v2'
    latestSeq = 2

    // No group event is delivered; only the 15s shell fallback poll observes
    // the changed shell and pulls the bounded latest page once.
    await advance(15_000)
    await advance(20)
    expect(shellCalls).toBe(1)
    expect(fullCalls).toBe(2)
    expect(turnCard(host, 'gturn_live')?.getAttribute('data-group-turn-state')).toBe('completed')
    expect(turnCard(host, 'gturn_live')?.textContent).toContain('Recovered reply')
    expect(host.textContent).toContain('recovered new post')

    // A second unchanged shell poll must not loop into another page fetch.
    await advance(15_000)
    await advance(20)
    expect(shellCalls).toBe(2)
    expect(fullCalls).toBe(2)
  })

  it('refetches server-filtered items when the member filter changes and keeps loading/error state', async () => {
    const itemsFor = (member: BotGroupMember, prefix: string): BotGroupItems => ({
      workers: [],
      recent: Array.from({ length: 8 }, (_, index) => ({
        turn: makeTurn({
          id: `gturn_${prefix}_${index}`, postId: `gpost_${prefix}_${index}`,
          memberId: member.id, memberName: member.name,
          replyText: `${prefix} reply ${index} ${'x'.repeat(3000)}`,
          createdAt: STAMP, updatedAt: STAMP_END,
        }),
        postSummary: `${prefix} recent ${index}`,
      })),
    })
    let resolveFiltered: ((value: BotGroupItems) => void) | null = null
    const itemCalls: Array<{ memberId?: string | null }> = []
    groupsApi.getBotGroup.mockResolvedValue({ group: makeGroup() })
    groupsApi.getBotGroupItems.mockImplementation((_groupId: string, options: { memberId?: string | null } = {}) => {
      itemCalls.push({ ...options })
      if (options.memberId === NOVA.id) {
        return new Promise<BotGroupItems>((resolve) => { resolveFiltered = resolve })
      }
      if (options.memberId === PATCH.id) {
        return Promise.reject(new Error('items exploded'))
      }
      return Promise.resolve(itemsFor(PATCH, 'patch'))
    })
    const host = await renderWorkspace(makeGroup())
    expect(itemCalls).toHaveLength(1)
    expect(host.querySelectorAll('[data-group-item-recent]')).toHaveLength(8)
    expect(host.textContent).toContain('patch recent 0')

    const novaFilter = host.querySelector<HTMLButtonElement>('[data-group-items-filter="gmem_nova"]')
    expect(novaFilter).not.toBeNull()
    await act(async () => { novaFilter?.click() })
    await act(async () => { await Promise.resolve() })
    expect(itemCalls.at(-1)?.memberId).toBe(NOVA.id)
    expect(host.querySelector('[aria-label="Group items"]')?.textContent).toContain('Loading…')
    expect(resolveFiltered).not.toBeNull()
    await act(async () => { resolveFiltered?.(itemsFor(NOVA, 'nova')) })
    await flush()
    expect(host.querySelectorAll('[data-group-item-recent]')).toHaveLength(8)
    expect(host.textContent).toContain('nova recent 0')
    expect(host.textContent).not.toContain('patch recent 0')

    const patchFilter = host.querySelector<HTMLButtonElement>('[data-group-items-filter="gmem_patch"]')
    await act(async () => { patchFilter?.click() })
    await flush()
    expect(itemCalls.at(-1)?.memberId).toBe(PATCH.id)
    expect(host.textContent).toContain('items exploded')
    expect(host.querySelector('[aria-label="Group items"]')?.textContent).not.toContain('Loading…')
  })

  it('loads the file index only on demand and refreshes when Files opens', async () => {
    const files: BotGroupFileEntry[] = [{
      groupId: GROUP_ID, memberId: NOVA.id, memberName: NOVA.name, workspaceKind: 'group',
      hostId: 'hst_local', botId: 'bot_nova', path: 'notes/plan.md', change: 'created',
      updatedAt: STAMP,
    }]
    groupsApi.getBotGroupFileIndex.mockResolvedValue({ files, hasMore: false })
    groupsApi.getBotGroup.mockResolvedValue({ group: makeGroup() })
    const host = await renderWorkspace(makeGroup())
    expect(groupsApi.getBotGroupFileIndex).not.toHaveBeenCalled()

    await act(async () => {
      eventsState.options?.onGroupChanged(GROUP_ID)
      eventsState.options?.onGroupChanged(GROUP_ID)
      eventsState.options?.onGroupChanged(GROUP_ID)
    })
    await flush(950)
    expect(groupsApi.getBotGroupFileIndex).not.toHaveBeenCalled()

    await act(async () => { sidebarTab(host, 'Files').click() })
    await flush(30)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(1)

    const close = host.querySelector<HTMLButtonElement>('aside[aria-label="Group sidebar"] button[aria-label="Close side panel"]')
      ?? Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.getAttribute('aria-label') === 'Close side panel')
    expect(close).not.toBeUndefined()
    await act(async () => { close?.click() })
    await flush(30)
    eventsState.options?.onGroupChanged(GROUP_ID)
    await flush(950)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(1)

    const panelToggle = host.querySelector<HTMLButtonElement>('header button[aria-label^="Side panel:"]')
    expect(panelToggle).not.toBeNull()
    await act(async () => { panelToggle?.click() })
    await flush(30)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(2)
  })

  it('resolves remote file links through the lazy index and falls back on failure', async () => {
    const linkTurn = makeTurn({
      id: 'gturn_link', postId: 'gpost_1', replyText: 'See `notes/remote.md`.',
    })
    const linkGroup = makeGroup({ posts: [makePost(1, [linkTurn], '@Nova link')] })
    const remoteFiles: BotGroupFileEntry[] = [{
      groupId: GROUP_ID, memberId: NOVA.id, memberName: NOVA.name, workspaceKind: 'bot',
      hostId: 'hst_local', botId: 'bot_nova', path: 'notes/remote.md', change: 'created',
      updatedAt: STAMP,
    }]
    groupsApi.getBotGroup.mockResolvedValue({ group: linkGroup })
    groupsApi.getBotGroupFileIndex.mockResolvedValue({
      files: remoteFiles,
      hasMore: false,
    })
    const host = await renderWorkspace(linkGroup)
    expect(groupsApi.getBotGroupFileIndex).not.toHaveBeenCalled()
    const link = host.querySelector<HTMLButtonElement>('button.chat-file-link')
    expect(link).not.toBeNull()
    await act(async () => { link?.click() })
    await flush(30)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(1)
    const tabs = host.querySelector('[role="tablist"][aria-label="Group workspace tabs"]')
    expect(tabs?.textContent).toContain('Nova · remote.md')

    // Fresh mount (without local workspace-state history) with an unavailable
    // index falls back to the shared room workspace instead of losing the click.
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    groupsApi.getBotGroupFileIndex.mockReset()
    groupsApi.getBotGroupFileIndex
      .mockRejectedValueOnce(new Error('index unavailable'))
      .mockResolvedValueOnce({ files: remoteFiles, hasMore: false })
    const fallbackHost = await renderWorkspace(linkGroup)
    const fallbackLink = fallbackHost.querySelector<HTMLButtonElement>('button.chat-file-link')
    await act(async () => { fallbackLink?.click() })
    await flush(30)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(1)
    const fallbackTabs = fallbackHost.querySelector('[role="tablist"][aria-label="Group workspace tabs"]')
    expect(fallbackTabs?.textContent).toContain('remote.md')
    expect(fallbackTabs?.textContent).not.toContain('Nova · remote.md')
    // A failed index load does not count toward the 15s TTL: clicking again
    // retries and can now resolve the remote-member workspace.
    await act(async () => { fallbackLink?.click() })
    await flush(30)
    expect(groupsApi.getBotGroupFileIndex).toHaveBeenCalledTimes(2)
    expect(fallbackHost.querySelector('[role="tablist"][aria-label="Group workspace tabs"]')?.textContent)
      .toContain('Nova · remote.md')
  })

  it('resets to a contiguous latest page when a refresh jumps past the loaded window', async () => {
    const room = installPagedRoom(40)
    const host = await renderWorkspace(room.currentGroup())
    expect(renderedPostSeqs(host)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    const scroll = host.querySelector<HTMLDivElement>('.chat-scroll')!
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => 1000 })

    // 80 new posts arrive (> 1 page); the latest page is now 81..120 and no
    // longer touches the previously loaded 1..40 window.
    room.addPosts(80)
    await act(async () => { eventsState.options?.onGroupChanged(GROUP_ID) })
    await flush(450)

    expect(room.fullCalls()).toBe(2)
    expect(room.transcriptCalls).toEqual([])
    const afterGap = renderedPostSeqs(host)
    expect(afterGap).toEqual(Array.from({ length: 40 }, (_, index) => 81 + index))
    expectContinuous(afterGap)
    expect(host.querySelector('[data-group-load-earlier] button')?.textContent)
      .toContain('Load earlier messages')

    // Load earlier resumes from the new earliest loaded seq (81), never
    // skipping the missing 41..80 middle.
    await clickLoadEarlier(host)
    let seqs = renderedPostSeqs(host)
    expect(seqs[0]).toBe(41)
    expect(seqs[seqs.length - 1]).toBe(120)
    expectContinuous(seqs)
    await clickLoadEarlier(host)
    seqs = renderedPostSeqs(host)
    expect(seqs[0]).toBe(1)
    expect(seqs[seqs.length - 1]).toBe(120)
    expectContinuous(seqs)
    expect(host.querySelector('[data-group-load-earlier]')).toBeNull()
    expect(room.transcriptCalls.map((call) => call.beforeSequence)).toEqual([81, 41])
    expect(room.fullCalls()).toBe(2)
    expect(Number.isFinite(scroll.scrollTop)).toBe(true)
  })

  it('replaces loaded earlier pages on a reconnect gap and reloads older pages contiguously', async () => {
    const room = installPagedRoom(80)
    const host = await renderWorkspace(room.currentGroup())
    expect(renderedPostSeqs(host)).toEqual(Array.from({ length: 40 }, (_, index) => 41 + index))
    await clickLoadEarlier(host)
    expect(renderedPostSeqs(host)).toEqual(Array.from({ length: 80 }, (_, index) => index + 1))
    expect(host.querySelector('[data-group-load-earlier]')).toBeNull()
    expect(room.transcriptCalls.map((call) => call.beforeSequence)).toEqual([41])

    // Reconnect after 45 new posts (81..125): latest page is 86..125, which is
    // not adjacent to the old 1..80 window (old max+1 = 81 < 86).
    room.addPosts(45)
    await act(async () => { eventsState.options?.onSync() })
    await flush(450)

    expect(room.fullCalls()).toBe(2)
    // The non-joining refresh resets to the contiguous latest page; it must
    // not fire an earlier-range refresh for the discarded window.
    expect(room.transcriptCalls).toHaveLength(1)
    let seqs = renderedPostSeqs(host)
    expect(seqs).toEqual(Array.from({ length: 40 }, (_, index) => 86 + index))
    expectContinuous(seqs)
    expect(host.querySelector('[data-group-load-earlier] button')).not.toBeNull()

    await clickLoadEarlier(host)
    seqs = renderedPostSeqs(host)
    expect(seqs[0]).toBe(46)
    expect(seqs[seqs.length - 1]).toBe(125)
    expectContinuous(seqs)
    await clickLoadEarlier(host)
    seqs = renderedPostSeqs(host)
    expect(seqs[0]).toBe(6)
    expect(seqs[seqs.length - 1]).toBe(125)
    expectContinuous(seqs)
    await clickLoadEarlier(host)
    seqs = renderedPostSeqs(host)
    expect(seqs).toEqual(Array.from({ length: 125 }, (_, index) => index + 1))
    expectContinuous(seqs)
    expect(host.querySelector('[data-group-load-earlier]')).toBeNull()
    expect(room.transcriptCalls.map((call) => call.beforeSequence)).toEqual([41, 86, 46, 6])
    expect(room.fullCalls()).toBe(2)
  })

  it('aborts an in-flight file-index load when the Files panel closes', async () => {
    let signals: AbortSignal[] = []
    groupsApi.getBotGroupFileIndex.mockImplementation((_groupId: string, options: { signal?: AbortSignal } = {}) => {
      if (options.signal !== undefined) signals.push(options.signal)
      return new Promise(() => {})
    })
    groupsApi.getBotGroup.mockResolvedValue({ group: makeGroup() })
    const host = await renderWorkspace(makeGroup())
    await act(async () => { sidebarTab(host, 'Files').click() })
    await flush(30)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close side panel"]')
    expect(close).not.toBeNull()
    await act(async () => { close?.click() })
    await flush(30)
    expect(signals[0]?.aborted).toBe(true)
  })
})
