import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BotGroup,
  BotGroupFileEntry,
  BotGroupFrozenTurn,
  BotGroupItems,
  BotGroupMember,
  BotGroupPost,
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
  connected: false,
  options: null as null | {
    onGroupChanged: (groupId: string) => void
    onGroupsChanged: () => void
    onSync: () => void
  },
}))
const projectionTracker = vi.hoisted(() => ({
  enabled: false,
  counts: new Map<string, number>(),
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
vi.mock('@shared/group/group-view-model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/group/group-view-model')>()
  return {
    ...actual,
    projectGroupTurn: (...args: Parameters<typeof actual.projectGroupTurn>) => {
      if (projectionTracker.enabled) {
        const turnId = args[0].id
        projectionTracker.counts.set(turnId, (projectionTracker.counts.get(turnId) ?? 0) + 1)
      }
      return actual.projectGroupTurn(...args)
    },
  }
})

import { dispatchChatEvents } from '@shared/chat/events'
import { disposeChatSessionStore } from '@shared/chat/registry'
import { deriveGroupRoomStatus, groupRoomStatusLabel } from '@shared/bot/group-status'
import { resetChatPacedText } from '@shared/session/chat/use-chat-paced-text'
import { resetChatDisclosures } from '@shared/session/chat/chat-disclosure-store'
import { translate } from '../i18n'
import { BotGroupWorkspace } from './BotGroupWorkspace'
import { BOT_WORKSPACE_STATE_STORAGE_KEY } from '../bot-workspace-state'
import { groupSummaryFromSnapshot } from './format'

const GROUP_ID = 'grp_scale'
const STAMP = '2026-12-01T10:00:00.000Z'
const STAMP_END = '2026-12-01T10:00:12.000Z'
const PAGE_LIMIT = 40
const FROZEN_ITEMS_PER_TURN = 16
const MEMBER_IDS = ['yancy', 'nova', 'remy', 'mia'] as const

type MemberKey = typeof MEMBER_IDS[number]

let root: Root | null = null
let container: HTMLDivElement | null = null
let restoreLayout: (() => void) | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  restoreLayout?.()
  restoreLayout = null
  projectionTracker.enabled = false
  projectionTracker.counts.clear()
  for (const id of MEMBER_IDS) disposeChatSessionStore('hst_local', `ses_${id}`)
  disposeChatSessionStore('hst_remote', 'ses_mia')
  vi.useRealTimers()
})

function member(id: MemberKey, index: number): BotGroupMember {
  const remote = id === 'mia'
  return {
    id: `gmem_${id}`, botHostId: remote ? 'hst_remote' : 'hst_local', botId: `bot_${id}`,
    name: id[0]!.toUpperCase() + id.slice(1), role: index === 0 ? 'Coordinator' : 'Member',
    avatarShape: 'orb', avatarColor: 'ink', sessionId: `ses_${id}`,
    hostName: remote ? 'Studio Mac' : 'WSL', hostOnline: true, presence: 'idle',
    joinedAt: STAMP,
  }
}

function worker(index: number, memberId: MemberKey) {
  return {
    id: `wrk_${index}`, title: `Worker ${index}`, status: 'completed', branch: `icode/wrk-${index}`,
    hostId: 'hst_local', repoId: 'repo_1', worktreeId: `wt_${index}`, sessionId: `ses_w_${index}`,
    botHostId: 'hst_local', botId: `bot_${memberId}`, report: `Report ${index}`,
    createdAt: STAMP, updatedAt: STAMP_END, endedAt: STAMP_END,
  }
}

interface ScaleState {
  posts: BotGroupPost[]
  members: BotGroupMember[]
  fileIndex: BotGroupFileEntry[]
  frozenRequests: Map<string, number>
}

function buildScaleState(): ScaleState {
  const members = MEMBER_IDS.map(member)
  const memberById = new Map(members.map((entry) => [entry.id, entry]))
  const posts: BotGroupPost[] = []
  let turnCounter = 0
  let workerCounter = 0

  const makeTurn = (
    post: BotGroupPost,
    memberId: MemberKey,
    status: BotGroupTurn['status'],
    overrides: Partial<BotGroupTurn> = {},
  ): BotGroupTurn => {
    turnCounter += 1
    const id = `gturn_scale_${turnCounter}`
    const entry = memberById.get(`gmem_${memberId}`)!
    return {
      id, postId: post.id, groupId: GROUP_ID, memberId: entry.id, memberName: entry.name,
      memberRole: entry.role, avatarShape: entry.avatarShape, avatarColor: entry.avatarColor,
      depth: 0, attempt: 1, status, triggerKind: 'mention',
      operationId: `trn_${id}`, hostTurnId: `trn_${id}`, sessionId: entry.sessionId,
      replyText: `Reply ${post.seq} from ${entry.name}`,
      createdAt: STAMP, startedAt: STAMP, endedAt: STAMP_END, updatedAt: STAMP_END,
      ...overrides,
    }
  }

  // Old posts (outside the latest page) hold a queued turn and a pending request.
  const oldQueuePost: BotGroupPost = {
    id: 'gpost_scale_1', groupId: GROUP_ID, seq: 1, text: '@Remy old queued follow-up',
    attachments: [], createdAt: STAMP, receipts: [], turns: [],
  }
  oldQueuePost.turns.push(makeTurn(oldQueuePost, 'remy', 'queued', {
    id: 'gturn_old_queued', operationId: '', hostTurnId: '', queueText: 'old queued follow-up text',
    replyText: '', startedAt: undefined, endedAt: undefined,
  }))
  posts.push(oldQueuePost)

  const oldPendingPost: BotGroupPost = {
    id: 'gpost_scale_2', groupId: GROUP_ID, seq: 2, text: '@Mia old waiting request',
    attachments: [], createdAt: STAMP, receipts: [], turns: [],
  }
  oldPendingPost.turns.push(makeTurn(oldPendingPost, 'mia', 'waiting', {
    id: 'gturn_old_pending', operationId: 'trn_old_host', hostTurnId: 'trn_old_host',
    replyText: '', startedAt: STAMP, endedAt: undefined,
    pendingRequest: {
      requestId: 'req_old_1', turnId: 'trn_old_host', kind: 'permission',
      payload: { tool: 'Bash', title: 'Run the old release build?', allowAlways: true },
    },
  }))
  posts.push(oldPendingPost)

  for (let seq = 3; seq <= 170; seq += 1) {
    const post: BotGroupPost = {
      id: `gpost_scale_${seq}`, groupId: GROUP_ID, seq,
      text: `@${MEMBER_IDS[seq % 4]!.replace(/^./u, (c) => c.toUpperCase())} scale post ${seq}.`,
      attachments: [], createdAt: STAMP, receipts: [], turns: [],
    }
    if (seq === 170) {
      for (const memberId of MEMBER_IDS) {
        const entry = memberById.get(`gmem_${memberId}`)!
        post.turns.push(makeTurn(post, memberId, 'running', {
          id: `gturn_live_${memberId}`,
          operationId: `trn_live_${memberId}`,
          hostTurnId: `trn_live_${memberId}`,
          replyText: '', startedAt: STAMP, endedAt: undefined, sessionId: entry.sessionId,
        }))
      }
      posts.push(post)
      continue
    }
    const turnCount = 2 + ((seq - 3) % 2)
    for (let index = 0; index < turnCount; index += 1) {
      const memberId = MEMBER_IDS[(seq + index) % 4]!
      const entry = memberById.get(`gmem_${memberId}`)!
      const turn = makeTurn(post, memberId, 'completed', {
        id: `gturn_scale_${seq}_${index}`,
        operationId: `trn_scale_${seq}_${index}`,
        hostTurnId: `trn_scale_${seq}_${index}`,
        sessionId: entry.sessionId,
      })
      // 66 historical turns carry a linked worker card (matches the real room).
      if (workerCounter < 66 && seq > 100 && index === 0) {
        workerCounter += 1
        turn.workers = [worker(workerCounter, memberId)]
      }
      post.turns.push(turn)
    }
    posts.push(post)
  }

  const fileIndex: BotGroupFileEntry[] = Array.from({ length: 66 }, (_, index) => {
    const remote = index === 65
    const owner = remote ? memberById.get('gmem_mia')! : memberById.get('gmem_yancy')!
    return {
      groupId: GROUP_ID, memberId: owner.id, memberName: owner.name,
      workspaceKind: remote ? 'bot' : 'group', hostId: owner.botHostId, botId: owner.botId,
      path: remote ? 'drafts/outline.md' : `notes/file-${index}.md`,
      change: 'created', updatedAt: STAMP,
    }
  })
  return { posts, members, fileIndex, frozenRequests: new Map() }
}

function frozenFor(turnId: string, operationId: string): BotGroupFrozenTurn {
  const [match] = /gturn_scale_(\d+)/u.exec(turnId) ?? []
  const seq = match === undefined ? 1 : Number(match)
  const items = Array.from({ length: FROZEN_ITEMS_PER_TURN }, (_, index) => ({
    ordinal: index + 1,
    turnId: operationId,
    kind: index === 0 ? 'message.completed' : 'tool.completed',
    payload: index === 0
      ? { messageId: `m_${turnId}`, text: `Frozen ${turnId} answer.` }
      : { toolCallId: `tool_${turnId}_${index}`, name: 'Read', path: `src/file-${seq}-${index}.ts`, output: 'x'.repeat(400) },
    createdAt: STAMP,
    updatedAt: STAMP,
  }))
  return {
    turn: { turnId: operationId, state: 'completed', prompt: '', startedAt: STAMP, endedAt: STAMP_END },
    items,
  }
}

function postSummary(post: BotGroupPost): string {
  if (post.text.trim() !== '') return post.text.trim()
  return post.attachments.map((attachment) => attachment.name).join(', ')
}

function buildSnapshot(state: ScaleState): BotGroup {
  const activeTurns = state.posts.flatMap((post) => post.turns
    .filter((turn) => ['delivering', 'running', 'waiting'].includes(turn.status))
    .map((turn) => ({ turn: { ...turn, workers: undefined }, postSeq: post.seq })))
  const queue = state.posts.flatMap((post) => post.turns
    .filter((turn) => ['queued', 'waiting_host'].includes(turn.status))
    .map((turn) => ({ turn: { ...turn, workers: undefined }, postSeq: post.seq, postSummary: postSummary(post) })))
  const pendingRequests = state.posts.flatMap((post) => post.turns
    .filter((turn) => turn.status === 'waiting' && turn.pendingRequest !== undefined)
    .map((turn) => {
      const owner = state.members.find((entry) => entry.id === turn.memberId)
      return {
        turnId: turn.id, postId: post.id, memberId: turn.memberId, memberName: turn.memberName,
        ...(owner?.sessionId === undefined ? {} : { sessionId: owner.sessionId }),
        request: turn.pendingRequest!,
        createdAt: turn.createdAt,
      }
    }))
  const members = state.members.map((entry) => {
    const pending = pendingRequests.some((request) => request.memberId === entry.id)
    const active = activeTurns.find((turn) => turn.turn.memberId === entry.id)
    const presence: BotGroupMember['presence'] = pending || active?.turn.status === 'waiting'
      ? 'needs'
      : active !== undefined
        ? 'working'
        : 'idle'
    return { ...entry, presence }
  })
  const page = state.posts.slice(-PAGE_LIMIT).map((post) => ({
    ...post,
    turns: post.turns.map((turn) => {
      const { frozen: _frozen, ...rest } = turn
      return rest
    }),
  }))
  return {
    id: GROUP_ID, name: 'Scale room', hostId: 'hst_local', hostName: 'WSL', hostOnline: true,
    folder: 'scale-room', workspacePath: '/home/u/.icode/group',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 3,
    createdAt: STAMP, updatedAt: STAMP,
    members,
    posts: page,
    hasEarlier: state.posts.length > page.length,
    beforeSequence: page[0]?.seq,
    pendingRequests,
    queue,
    activeTurns,
  }
}

function buildItems(state: ScaleState): BotGroupItems {
  const workers: BotGroupItems['workers'] = []
  for (const post of state.posts) {
    for (const turn of post.turns) {
      for (const entry of turn.workers ?? []) {
        workers.push({
          worker: entry,
          memberId: turn.memberId,
          memberName: turn.memberName,
        })
      }
    }
  }
  const recent = state.posts
    .flatMap((post) => post.turns
      .filter((turn) => ['completed', 'failed', 'cancelled'].includes(turn.status))
      .map((turn) => ({ turn, postSummary: postSummary(post) })))
    .sort((left, right) => (
      (right.turn.endedAt ?? right.turn.updatedAt).localeCompare(left.turn.endedAt ?? left.turn.updatedAt)
    ))
    .slice(0, 8)
  return { workers, recent }
}

function buildTranscriptPage(state: ScaleState, beforeSequence?: number, limit = PAGE_LIMIT) {
  const capped = Math.max(1, Math.min(limit, PAGE_LIMIT))
  const eligible = state.posts.filter((post) => beforeSequence === undefined || post.seq < beforeSequence)
  const page = eligible.slice(-capped).map((post) => ({
    ...post,
    turns: post.turns.map((turn) => {
      const { frozen: _frozen, ...rest } = turn
      return rest
    }),
  }))
  const first = page[0]?.seq
  return {
    posts: page,
    hasEarlier: first !== undefined && state.posts.some((post) => post.seq < first),
    ...(first === undefined ? {} : { beforeSequence: first }),
  }
}

function installScrollLayout(): void {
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
  restoreLayout = () => {
    Element.prototype.getBoundingClientRect = originalRect
    if (clientHeightDescriptor !== undefined) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor)
    }
  }
}

function session(id: string): Session {
  return {
    id, worktreeId: 'wt_1', title: id, kind: 'chat', harness: 'claude',
    providerId: '', permissionMode: 'ask', state: 'live', exitCode: null,
    exitRequested: false, error: null, resumeAvailable: false,
    createdAt: STAMP, updatedAt: STAMP,
  }
}

function installApiMocks(state: ScaleState): {
  snapshotSizes: number[]
  snapshotPostCounts: number[]
  rowsCalls: string[]
} {
  const snapshotSizes: number[] = []
  const snapshotPostCounts: number[] = []
  const rowsCalls: string[] = []
  groupsApi.getBotGroup.mockImplementation(() => {
    const group = structuredClone(buildSnapshot(state))
    snapshotSizes.push(JSON.stringify(group).length)
    snapshotPostCounts.push(group.posts.length)
    return Promise.resolve({ group })
  })
  groupsApi.getBotGroupTranscript.mockImplementation((_groupId: string, options: {
    beforeSequence?: number
    limit?: number
  } = {}) => Promise.resolve(structuredClone(buildTranscriptPage(state, options.beforeSequence, options.limit))))
  groupsApi.getBotGroupTurnRows.mockImplementation((_groupId: string, turnId: string) => {
    rowsCalls.push(turnId)
    state.frozenRequests.set(turnId, (state.frozenRequests.get(turnId) ?? 0) + 1)
    const turn = state.posts.flatMap((post) => post.turns).find((entry) => entry.id === turnId)
    const operationId = turn?.operationId || turn?.hostTurnId || `trn_${turnId}`
    return Promise.resolve({ turnId, frozen: structuredClone(frozenFor(turnId, operationId)) })
  })
  groupsApi.getBotGroupFileIndex.mockImplementation(() => Promise.resolve({
    files: structuredClone(state.fileIndex), hasMore: false,
  }))
  groupsApi.getBotGroupItems.mockImplementation(() => Promise.resolve(structuredClone(buildItems(state))))
  return { snapshotSizes, snapshotPostCounts, rowsCalls }
}

function wireScrollScrollHeight(scroll: HTMLElement): void {
  Object.defineProperty(scroll, 'scrollHeight', {
    configurable: true,
    get() {
      const timeline = scroll.querySelector<HTMLElement>('[data-group-timeline]')
      const height = timeline === null ? 0 : Number.parseFloat(timeline.style.height || '0')
      return Number.isFinite(height) ? height : 0
    },
  })
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    if (ms > 0) await vi.advanceTimersByTimeAsync(ms)
    else await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

async function scrollTo(scroll: HTMLElement, top: number): Promise<void> {
  await act(async () => {
    scroll.scrollTop = top
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await flush(10)
}

async function scrollToBottom(scroll: HTMLElement): Promise<void> {
  wireScrollScrollHeight(scroll)
  await scrollTo(scroll, Math.max(0, scroll.scrollHeight - 600))
}

async function renderWorkspace(
  state: ScaleState,
  overrides: { withSidebarStatus?: boolean; onGroupUpdated?: (group: BotGroup) => void } = {},
): Promise<{ workspace: HTMLElement; scroll: HTMLElement }> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props = {
    groupId: GROUP_ID,
    localHostId: 'hst_local',
    entries: [],
    hosts: [],
    onOpenBotChat: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
    onBackToWorkbench: vi.fn(),
    ...(overrides.onGroupUpdated === undefined ? {} : { onGroupUpdated: overrides.onGroupUpdated }),
  }
  if (overrides.withSidebarStatus === true) {
    function RoomHarness() {
      const [summary, setSummary] = useState(() => groupSummaryFromSnapshot(buildSnapshot(state)))
      return createElement('div', null,
        createElement(BotGroupWorkspace, {
          ...props,
          onGroupUpdated: (next: BotGroup) => {
            setSummary(groupSummaryFromSnapshot(next))
            overrides.onGroupUpdated?.(next)
          },
        }),
        createElement('div', { 'data-testid': 'sidebar-group-status' },
          groupRoomStatusLabel(deriveGroupRoomStatus(summary), translate)),
      )
    }
    await act(async () => { root?.render(createElement(RoomHarness)) })
  } else {
    await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
  }
  await flush(40)
  const workspace = container.querySelector<HTMLElement>('section[aria-label="Group workspace"]')!
  const scroll = workspace.querySelector<HTMLElement>('.chat-scroll')!
  return { workspace, scroll }
}

function sidebarTab(host: HTMLElement, label: string): HTMLButtonElement {
  const tab = Array.from(host.querySelectorAll<HTMLButtonElement>('aside[aria-label="Group sidebar"] [role="tab"]'))
    .find((entry) => entry.textContent?.includes(label))
  if (tab === undefined) throw new Error(`sidebar tab not found: ${label}`)
  return tab
}

function mountedTurnIds(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('article[data-turn-id]'))
    .map((article) => article.dataset.turnId ?? '')
    .filter((id) => id !== '')
}

describe('large group room rendering', () => {
  beforeEach(() => {
    window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    for (const fn of Object.values(groupsApi)) fn.mockReset()
    for (const fn of Object.values(workersApi)) fn.mockReset()
    for (const fn of Object.values(sessionApi)) fn.mockReset()
    for (const fn of Object.values(harnessApi)) fn.mockReset()
    for (const fn of Object.values(chatApi)) fn.mockReset()
    eventsState.options = null
    eventsState.connected = false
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
    sessionApi.getSession.mockImplementation((_hostId: string, id: string) =>
      Promise.resolve({ session: session(id) }))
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
    chatApi.getChatHistory.mockImplementation((_hostId: string, id: string) => Promise.resolve({
      turns: [{
        turnId: `trn_live_${MEMBER_IDS.find((memberId) => id === `ses_${memberId}`) ?? 'yancy'}`,
        state: 'streaming', prompt: '',
        startedAt: STAMP,
      }],
      items: [],
      requests: [],
      hasMore: false,
    }))
  })

  it('opens a 170-post room with bounded pages, virtual rows, lazy rows/files/items and earlier paging', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    installScrollLayout()
    const state = buildScaleState()
    const totalTurns = state.posts.reduce((total, post) => total + post.turns.length, 0)
    expect(state.posts.length).toBeGreaterThanOrEqual(170)
    expect(totalTurns).toBeGreaterThan(400)
    expect(totalTurns * FROZEN_ITEMS_PER_TURN).toBeGreaterThan(6000)

    const mocks = installApiMocks(state)
    const { workspace, scroll } = await renderWorkspace(state)
    expect(mocks.snapshotPostCounts.every((count) => count <= PAGE_LIMIT)).toBe(true)
    expect(Math.max(...mocks.snapshotSizes)).toBeLessThan(1 << 20)
    expect(groupsApi.getBotGroup.mock.calls.length).toBeGreaterThanOrEqual(1)
    // The room shell carries cross-page queue and pending state immediately.
    expect(workspace.querySelector('[data-group-queue-count]')?.textContent)
      .toContain('old queued follow-up text')
    expect(workspace.querySelector('[data-group-request-card="gmem_mia"]')?.textContent)
      .toContain('Run the old release build?')
    expect(groupsApi.getBotGroupItems).toHaveBeenCalled()
    // The file index loads on demand only; Files is closed on opening the room.
    expect(groupsApi.getBotGroupFileIndex).not.toHaveBeenCalled()

    await scrollToBottom(scroll)
    const virtualRows = workspace.querySelectorAll('[data-virtual-row]')
    expect(virtualRows.length).toBeGreaterThan(0)
    expect(virtualRows.length).toBeLessThan(60)
    const initialTurns = mountedTurnIds(workspace)
    expect(initialTurns.length).toBeGreaterThan(0)
    expect(initialTurns.length).toBeLessThan(40)

    // Frozen rows load lazily for visible completed turns and stay cached.
    expect(mocks.rowsCalls.length).toBeGreaterThan(0)
    expect(mocks.rowsCalls.length).toBeLessThan(40)
    expect(new Set(mocks.rowsCalls).size).toBe(mocks.rowsCalls.length)
    expect(workspace.querySelector('[data-group-turn-frozen="true"]')).not.toBeNull()
    const rowsCallsBefore = mocks.rowsCalls.length
    await act(async () => {
      eventsState.options?.onGroupChanged(GROUP_ID)
      await vi.advanceTimersByTimeAsync(200)
    })
    await flush(20)
    expect(mocks.rowsCalls.length).toBe(rowsCallsBefore)
    expect(mocks.snapshotPostCounts.every((count) => count <= PAGE_LIMIT)).toBe(true)

    // Items and Files panels use the lazy endpoints, not historical posts.
    expect(workspace.querySelectorAll('[data-group-item-recent]').length).toBe(8)
    expect(workspace.querySelector('[data-group-items-section="workers"]')?.textContent)
      .toContain('Worker 1')
    const filesCallsBefore = groupsApi.getBotGroupFileIndex.mock.calls.length
    await act(async () => { sidebarTab(workspace, 'Files').click() })
    await flush(20)
    expect(groupsApi.getBotGroupFileIndex.mock.calls.length).toBeGreaterThan(filesCallsBefore)
    expect(workspace.querySelector('aside[aria-label="Group sidebar"]')?.textContent)
      .toContain('drafts')

    // Load earlier pages via the cursor API and keep the reading anchor.
    await act(async () => { sidebarTab(workspace, 'Items').click() })
    await flush(10)
    await scrollToBottom(scroll)
    const beforeAnchor = scroll.scrollTop
    const transcriptCallsBefore = groupsApi.getBotGroupTranscript.mock.calls.length
    await scrollTo(scroll, 500)
    const middleBefore = scroll.scrollTop
    const loadEarlier = workspace.querySelector<HTMLButtonElement>('[data-group-load-earlier] button')
    expect(loadEarlier?.textContent).toContain('Load earlier messages')
    await act(async () => { loadEarlier?.click() })
    await flush(30)
    expect(groupsApi.getBotGroupTranscript).toHaveBeenCalledTimes(transcriptCallsBefore + 1)
    const call = groupsApi.getBotGroupTranscript.mock.calls[transcriptCallsBefore] as [string, { beforeSequence?: number; limit?: number }]
    expect(call[0]).toBe(GROUP_ID)
    expect(call[1].beforeSequence).toBe(131)
    expect(call[1].limit).toBe(PAGE_LIMIT)
    expect(scroll.scrollTop).toBeGreaterThan(middleBefore)
    expect(beforeAnchor).toBeGreaterThan(0)

    await scrollTo(scroll, 0)
    await flush(30)
    const texts = Array.from(workspace.querySelectorAll<HTMLElement>('[data-virtual-row]'))
      .map((row) => row.textContent ?? '')
      .join('\n')
    const loadedSeqs = Array.from(texts.matchAll(/scale post (\d+)\./gu), (match) => Number(match[1]))
    expect(loadedSeqs.some((seq) => seq <= 130)).toBe(true)
  })

  it('streams four seats with bounded renders and keeps header, sidebar, queue and old pending state consistent', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(STAMP))
    const state = buildScaleState()
    const mocks = installApiMocks(state)
    const errors: unknown[][] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args)
    })
    try {
      installScrollLayout()
      const { workspace, scroll } = await renderWorkspace(state, { withSidebarStatus: true })
      expect(workspace.textContent).toContain('Waiting')
      expect(container?.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('Needs you')
      expect(workspace.querySelector('[data-group-queue-count]')?.textContent).toContain('old queued follow-up')
      expect(workspace.querySelector('[data-group-request-card="gmem_mia"]')).not.toBeNull()

      await scrollToBottom(scroll)
      const visibleTurns = mountedTurnIds(workspace)
      for (const memberId of MEMBER_IDS) {
        expect(visibleTurns).toContain(`gturn_live_${memberId}`)
      }
      const rowsCallsBefore = mocks.rowsCalls.length

      projectionTracker.counts.clear()
      projectionTracker.enabled = true
      const deltasPerSeat = 4
      for (let index = 0; index < deltasPerSeat; index += 1) {
        for (const memberId of MEMBER_IDS) {
          await act(async () => {
            dispatchChatEvents(memberId === 'mia' ? 'hst_remote' : 'hst_local', [{
              sessionId: `ses_${memberId}`,
              type: 'message.delta',
              turnId: `trn_live_${memberId}`,
              ordinal: 0,
              data: { text: `Streaming ${memberId} ${index} ` },
            }])
            await vi.advanceTimersByTimeAsync(10)
          })
        }
      }
      await flush(600)
      projectionTracker.enabled = false
      expect(workspace.textContent).toContain('Streaming mia 3')

      // Only the four affected active turns re-project; history turns stay memoized.
      const countedTurns = [...projectionTracker.counts.keys()].sort()
      expect(countedTurns).toEqual(MEMBER_IDS.map((memberId) => `gturn_live_${memberId}`).sort())
      for (const memberId of MEMBER_IDS) {
        const count = projectionTracker.counts.get(`gturn_live_${memberId}`) ?? 0
        expect(count).toBeGreaterThanOrEqual(1)
        expect(count).toBeLessThanOrEqual(deltasPerSeat * 3 + 2)
      }
      expect(mocks.rowsCalls.length).toBe(rowsCallsBefore)

      // A burst of group.changed events coalesces into one bounded refresh and
      // the unchanged room does not re-project historical turns.
      const groupCallsBeforeEvents = groupsApi.getBotGroup.mock.calls.length
      projectionTracker.counts.clear()
      projectionTracker.enabled = true
      await act(async () => {
        eventsState.options?.onGroupChanged(GROUP_ID)
        eventsState.options?.onGroupChanged(GROUP_ID)
        eventsState.options?.onGroupChanged(GROUP_ID)
        await vi.advanceTimersByTimeAsync(200)
      })
      await flush(20)
      expect(groupsApi.getBotGroup.mock.calls.length).toBe(groupCallsBeforeEvents + 1)
      expect([...projectionTracker.counts.keys()]).toEqual([])
      projectionTracker.enabled = false
      await act(async () => { await vi.advanceTimersByTimeAsync(900) })
      await flush(20)
      expect(groupsApi.getBotGroupFileIndex).not.toHaveBeenCalled()
      expect(groupsApi.getBotGroupItems.mock.calls.length).toBeGreaterThan(1)

      // Fallback polling stays bounded and does not loop.
      const polls = 2
      for (let index = 0; index < polls; index += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      }
      await flush(20)
      expect(groupsApi.getBotGroup.mock.calls.length).toBe(groupCallsBeforeEvents + 1 + polls)

      // Complete the four live turns and resolve the old pending request; the
      // old queued turn remains visible in the queue.
      const liveCompletedAt = new Date(Date.parse(STAMP) + 20_000).toISOString()
      for (const memberId of MEMBER_IDS) {
        const post = state.posts.find((entry) => entry.seq === 170)!
        const turn = post.turns.find((entry) => entry.id === `gturn_live_${memberId}`)!
        turn.status = 'completed'
        turn.replyText = `Final ${memberId} reply`
        turn.endedAt = liveCompletedAt
        turn.updatedAt = liveCompletedAt
      }
      const pendingTurn = state.posts.find((entry) => entry.seq === 2)!.turns[0]!
      pendingTurn.status = 'completed'
      pendingTurn.replyText = 'Old request resolved'
      pendingTurn.endedAt = liveCompletedAt
      pendingTurn.updatedAt = liveCompletedAt
      delete pendingTurn.pendingRequest
      await act(async () => {
        eventsState.options?.onGroupChanged(GROUP_ID)
        await vi.advanceTimersByTimeAsync(200)
        for (const memberId of MEMBER_IDS) {
          dispatchChatEvents(memberId === 'mia' ? 'hst_remote' : 'hst_local', [
            {
              sessionId: `ses_${memberId}`, type: 'message.completed',
              turnId: `trn_live_${memberId}`, ordinal: 0,
              data: { messageId: `m_final_${memberId}`, text: `Final ${memberId} reply` },
            },
            {
              sessionId: `ses_${memberId}`, type: 'turn.completed',
              turnId: `trn_live_${memberId}`, ordinal: 0, data: {},
            },
          ])
        }
      })
      await flush(50)
      expect(workspace.textContent).toContain('Final yancy reply')
      expect(workspace.textContent).toContain('All members idle')
      expect(container?.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('Idle')
      expect(workspace.querySelector('[data-group-queue-count]')?.textContent).toContain('old queued follow-up')
      expect(workspace.querySelector('[data-group-request-card="gmem_mia"]')).toBeNull()

      // The old queued turn (outside the loaded page) drives header/sidebar
      // state while running and clears when it completes.
      const queuedTurn = state.posts.find((entry) => entry.seq === 1)!.turns[0]!
      queuedTurn.status = 'running'
      queuedTurn.operationId = 'trn_old_live'
      queuedTurn.hostTurnId = 'trn_old_live'
      queuedTurn.startedAt = liveCompletedAt
      await act(async () => {
        eventsState.options?.onGroupChanged(GROUP_ID)
        await vi.advanceTimersByTimeAsync(200)
      })
      await flush(20)
      expect(workspace.textContent).toContain('Working')
      expect(container?.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('1 working')
      expect(workspace.querySelector('[data-group-queue-count]')).toBeNull()
      expect(workspace.querySelector('article[data-turn-id="gturn_old_queued"]')).toBeNull()

      queuedTurn.status = 'completed'
      queuedTurn.replyText = 'Old queued done'
      queuedTurn.endedAt = liveCompletedAt
      queuedTurn.updatedAt = liveCompletedAt
      await act(async () => {
        eventsState.options?.onGroupChanged(GROUP_ID)
        await vi.advanceTimersByTimeAsync(200)
      })
      await flush(20)
      expect(workspace.textContent).toContain('All members idle')
      expect(container?.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('Idle')

      const depthErrors = errors.filter((args) => {
        const text = args.map(String).join(' ')
        return text.includes('Maximum update depth') || text.includes('React error #185')
      })
      expect(depthErrors).toEqual([])
      expect(Math.max(...mocks.snapshotSizes)).toBeLessThan(1 << 20)
      expect(mocks.snapshotPostCounts.every((count) => count <= PAGE_LIMIT)).toBe(true)
    } finally {
      errorSpy.mockRestore()
    }
  }, 30_000)
})
