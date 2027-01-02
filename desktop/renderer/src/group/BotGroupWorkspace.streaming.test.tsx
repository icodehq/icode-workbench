import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMember, BotGroupPost, BotGroupTurn, BotGroupWorker } from '@shared/client/types/group'
import type { Session } from '@shared/client/types/session'

const groupsApi = vi.hoisted(() => ({
  getBotGroup: vi.fn(),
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
  getBotGroupTranscript: vi.fn(),
  getBotGroupTurnRows: vi.fn(),
  getBotGroupFileIndex: vi.fn(),
  getBotGroupItems: vi.fn(),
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

vi.mock('@shared/client/api/groups', () => groupsApi)
vi.mock('@shared/client/api/workers', () => workersApi)
vi.mock('@shared/client/api/sessions', () => sessionApi)
vi.mock('@shared/client/api/harnesses', () => harnessApi)
vi.mock('@shared/client/api/chat', () => chatApi)
vi.mock('./use-group-events', () => ({ useGroupEvents: () => false }))

import { dispatchChatEvents } from '@shared/chat/events'
import { disposeChatSessionStore } from '@shared/chat/registry'
import { resetChatPacedText } from '@shared/session/chat/use-chat-paced-text'
import { resetChatDisclosures } from '@shared/session/chat/chat-disclosure-store'
import { deriveGroupRoomStatus, groupRoomStatusLabel } from '@shared/bot/group-status'
import { translate } from '../i18n'
import { BotGroupWorkspace } from './BotGroupWorkspace'
import { BOT_WORKSPACE_STATE_STORAGE_KEY } from '../bot-workspace-state'
import { groupSummaryFromSnapshot } from './format'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  for (const id of ['ses_yancy', 'ses_nova', 'ses_remy', 'ses_mia']) {
    disposeChatSessionStore('hst_local', id)
  }
  vi.useRealTimers()
})

const memberIds = ['yancy', 'nova', 'remy', 'mia'] as const

function member(id: string, index: number): BotGroupMember {
  return {
    id: `gmem_${id}`, botHostId: 'hst_local', botId: `bot_${id}`, name: id[0]!.toUpperCase() + id.slice(1),
    role: index === 0 ? 'Coordinator' : 'Member', avatarShape: 'orb', avatarColor: 'ink',
    sessionId: `ses_${id}`, hostName: 'WSL', hostOnline: true, presence: 'idle',
    joinedAt: '2026-12-01T10:00:00Z',
  }
}

function turn(index: number, memberId: string, overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: `gturn_${index}`, postId: `gpost_${index}`, groupId: 'grp_team',
    memberId: `gmem_${memberId}`, memberName: memberId, memberRole: 'Member',
    avatarShape: 'orb', avatarColor: 'ink', depth: 0, attempt: 1, status: 'completed',
    triggerKind: 'mention', operationId: `trn_${index}`, replyText: `Reply ${index}`,
    createdAt: '2026-12-01T10:00:00Z', startedAt: '2026-12-01T10:00:01Z',
    endedAt: '2026-12-01T10:00:02Z', updatedAt: '2026-12-01T10:00:02Z',
    ...overrides,
  }
}

function post(index: number, turns: BotGroupTurn[] = []): BotGroupPost {
  return {
    id: `gpost_${index}`, groupId: 'grp_team', seq: index, text: `Post ${index}`,
    attachments: [], createdAt: '2026-12-01T10:00:00Z', turns, receipts: [],
  }
}

function makeGroup(posts: BotGroupPost[]): BotGroup {
  return {
    id: 'grp_team', name: 'iCode Team', hostId: 'hst_local', hostName: 'WSL', hostOnline: true,
    folder: 'icode-team', workspacePath: '/home/u/.icode/group',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 4,
    createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    members: memberIds.map(member), posts, pendingRequests: [],
  }
}

function session(id: string): Session {
  return {
    id, worktreeId: 'wt_1', title: id, kind: 'chat', harness: 'claude',
    providerId: '', permissionMode: 'ask', state: 'live', exitCode: null,
    exitRequested: false, error: null, resumeAvailable: false,
    createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
  }
}

const baseChatHistory = (id: string) => ({
  turns: [{
    turnId: `trn_${id}`, state: 'completed', prompt: 'hi',
    startedAt: '2026-12-01T10:00:00Z', endedAt: '2026-12-01T10:00:02Z',
  }],
  items: [{
    ordinal: 1, turnId: `trn_${id}`, kind: 'message.completed',
    payload: { messageId: `m_${id}`, text: `Reply from ${id}` },
    createdAt: '2026-12-01T10:00:01Z', updatedAt: '2026-12-01T10:00:01Z',
  }],
  requests: [], hasMore: false,
})


const POLL_MS = 10_000
const LATEST_PAGE_LIMIT = 40
const FINAL_REPLY = 'Done: merged PR #102 and pushed the branch.'

function richTurn(index: number, seat: typeof memberIds[number], overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return turn(index, seat, {
    sessionId: `ses_${seat}`,
    replyText: `Reply ${index}`,
    ...overrides,
  })
}

function completedWorker(index: number, seat: typeof memberIds[number]) {
  return {
    id: `wrk_${index}`,
    title: `Review PR #${index}`,
    status: 'completed',
    branch: `icode/pr-${index}`,
    hostId: 'hst_local',
    repoId: 'repo_1',
    worktreeId: `wt_${index}`,
    sessionId: `ses_w_${index}`,
    botHostId: 'hst_local',
    botId: `bot_${seat}`,
    report: `Merged PR #${index} and pushed the branch.`,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:04:48.000Z',
    endedAt: '2026-12-01T10:04:48.000Z',
  }
}

function runningWorker(seat: typeof memberIds[number]) {
  return {
    id: 'wrk_live',
    title: 'Review: PR #102',
    status: 'running',
    branch: 'icode/pr-102',
    hostId: 'hst_local',
    repoId: 'repo_1',
    worktreeId: 'wt_live',
    sessionId: 'ses_w_live',
    botHostId: 'hst_local',
    botId: `bot_${seat}`,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  }
}

function historyItemsForTurn(index: number, turnId: string): Record<string, unknown>[] {
  const path = `src/modules/feature-${index}/nested/component-file-${index}.tsx`
  return [
    {
      ordinal: index * 10 + 1, turnId, kind: 'reasoning.completed',
      payload: { reasoningId: `r${index}`, text: `Checked release flow ${index}.`, durationMs: 900 },
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    },
    {
      ordinal: index * 10 + 2, turnId, kind: 'tool.started',
      payload: { toolCallId: `t${index}`, name: 'Read', path },
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    },
    {
      ordinal: index * 10 + 3, turnId, kind: 'file.changed',
      payload: { toolCallId: `f${index}`, path, changeKind: 'edited', diff: '-old\n+new', additions: 1, deletions: 1 },
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    },
    {
      ordinal: index * 10 + 4, turnId, kind: 'message.completed',
      payload: { messageId: `m${index}`, text: `Reply ${index}` },
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    },
  ]
}

function buildRoomFixture() {
  const basePosts: BotGroupPost[] = []
  const histories: Record<string, { turns: unknown[]; items: unknown[]; requests: unknown[] }> = {}
  for (const id of memberIds) histories[`ses_${id}`] = { turns: [], items: [], requests: [] }

  for (let index = 1; index <= 166; index += 1) {
    const seat = index === 166 ? memberIds[0]! : memberIds[index % 4]!
    if (index === 166) {
      basePosts.push(post(index, [richTurn(index, seat, {
        id: 'gturn_live',
        postId: 'gpost_166',
        operationId: 'trn_live',
        hostTurnId: 'trn_live',
        status: 'running',
        replyText: '',
        endedAt: undefined,
        updatedAt: '2026-12-01T10:00:05.000Z',
        workers: [runningWorker(seat)],
      })]))
      continue
    }
    const worker = index > 100 ? completedWorker(index, seat) : undefined
    basePosts.push(post(index, [richTurn(index, seat, {
      operationId: `trn_${index}`,
      hostTurnId: `trn_${index}`,
      ...(worker === undefined ? {} : { workers: [worker] }),
    })]))
    const history = histories[`ses_${seat}`]!
    history.turns.push({
      turnId: `trn_${index}`, state: 'completed', prompt: 'go',
      startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:00:02.000Z',
    })
    history.items.push(...historyItemsForTurn(index, `trn_${index}`))
  }

  // Yancy's live streaming turn lives in the seat transcript store; group
  // events stream message deltas keyed by the same operation id.
  histories.ses_yancy!.turns.push({
    turnId: 'trn_live', state: 'streaming', prompt: 'go',
    startedAt: '2026-12-01T10:00:05.000Z',
  })

  for (const id of memberIds) {
    const history = histories[`ses_${id}`]!
    history.items = history.items.slice(-240)
  }

  return { basePosts, histories }
}

function materializePosts(
  fixture: ReturnType<typeof buildRoomFixture>,
  completed: boolean,
): BotGroup['posts'] {
  return fixture.basePosts.map((entry) => ({
    ...entry,
    turns: entry.turns.map((entryTurn) => {
      if (entryTurn.id !== 'gturn_live') return entryTurn
      if (!completed) return entryTurn
      return {
        ...entryTurn,
        status: 'completed' as const,
        replyText: FINAL_REPLY,
        endedAt: '2026-12-01T10:00:12.000Z',
        updatedAt: '2026-12-01T10:00:12.000Z',
        workers: [{
          ...runningWorker('yancy'),
          status: 'completed',
          report: 'Merged PR #102 and pushed the branch.',
          updatedAt: '2026-12-01T10:04:50.000Z',
          endedAt: '2026-12-01T10:04:48.000Z',
        }],
      }
    }),
  }))
}

function makeLiveSnapshot(
  fixture: ReturnType<typeof buildRoomFixture>,
  completed: boolean,
): BotGroup {
  const allPosts = materializePosts(fixture, completed)
  const posts = allPosts.slice(-LATEST_PAGE_LIMIT)
  const activeTurns = allPosts.flatMap((entry) => entry.turns
    .filter((entryTurn) => ['delivering', 'running', 'waiting'].includes(entryTurn.status))
    .map((entryTurn) => ({ turn: entryTurn, postSeq: entry.seq })))
  const group = makeGroup(posts)
  group.hasEarlier = allPosts.length > posts.length
  group.beforeSequence = posts[0]?.seq
  group.activeTurns = activeTurns
  group.queue = []
  group.pendingRequests = []
  group.members = group.members.map((entry) => (
    entry.id === 'gmem_yancy'
      ? {
          ...entry,
          presence: completed ? 'idle' : 'working',
          ...(completed ? {} : { activeWorkers: [runningWorker('yancy')] }),
        }
      : entry
  ))
  return group
}

function makeLiveItems(
  fixture: ReturnType<typeof buildRoomFixture>,
  completed: boolean,
): {
  workers: Array<{ worker: BotGroupWorker; memberId: string; memberName: string }>
  recent: Array<{ turn: BotGroupTurn; postSummary: string }>
} {
  const allPosts = materializePosts(fixture, completed)
  const byId = new Map<string, { worker: BotGroupWorker; memberId: string; memberName: string }>()
  for (const entry of allPosts) {
    for (const entryTurn of entry.turns) {
      for (const worker of entryTurn.workers ?? []) {
        byId.set(worker.id, { worker, memberId: entryTurn.memberId, memberName: entryTurn.memberName })
      }
    }
  }
  const workers = [...byId.values()].sort((left, right) => {
    const leftActive = ['starting', 'running', 'waiting'].includes(left.worker.status) ? 0 : 1
    const rightActive = ['starting', 'running', 'waiting'].includes(right.worker.status) ? 0 : 1
    if (leftActive !== rightActive) return leftActive - rightActive
    return (right.worker.updatedAt ?? '').localeCompare(left.worker.updatedAt ?? '')
  })
  const recent = allPosts
    .flatMap((entry) => entry.turns
      .filter((entryTurn) => ['completed', 'failed', 'cancelled'].includes(entryTurn.status))
      .map((entryTurn) => ({ turn: entryTurn, postSummary: entry.text })))
    .sort((left, right) => (right.turn.endedAt ?? right.turn.updatedAt).localeCompare(left.turn.endedAt ?? left.turn.updatedAt))
    .slice(0, 8)
  return { workers, recent }
}

async function flushFake(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('group room streaming regression', () => {
  beforeEach(() => {
    window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    for (const fn of Object.values(groupsApi)) fn.mockReset()
    sessionApi.getSession.mockReset()
    harnessApi.listHarnesses.mockReset()
    for (const fn of Object.values(chatApi)) fn.mockReset()
    resetChatPacedText()
    resetChatDisclosures()
    groupsApi.createGroupFileSource.mockImplementation(() => ({
      key: 'group:grp_team',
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
    sessionApi.getSession.mockImplementation((_hostId: string, id: string) =>
      Promise.resolve({ session: session(id) }))
    harnessApi.listHarnesses.mockResolvedValue({
      harnesses: [{
        id: 'claude', label: 'Claude', group: 'primary', status: 'available',
        capabilities: { hook: false, program: false, title: false, plugin: false, chat: true, chatSteer: true, chatPermissionModes: ['ask'] },
      }],
    })
    groupsApi.getBotGroup.mockReset()
    groupsApi.getBotGroupTranscript.mockReset()
    groupsApi.getBotGroupTurnRows.mockReset()
    groupsApi.getBotGroupFileIndex.mockReset()
    groupsApi.getBotGroupItems.mockReset()
    groupsApi.getBotGroupTranscript.mockResolvedValue({ posts: [], hasEarlier: false })
    groupsApi.getBotGroupTurnRows.mockResolvedValue({ frozen: null })
    groupsApi.getBotGroupFileIndex.mockResolvedValue({ files: [], hasMore: false })
    groupsApi.getBotGroupItems.mockResolvedValue({ workers: [], recent: [] })
    chatApi.listChatQueue.mockResolvedValue({ queue: [], pause: null })
    chatApi.listChatAttachments.mockResolvedValue({ attachments: [] })
    chatApi.getSubagentChatHistory.mockResolvedValue({ items: [], hasMore: false })
  })

  it('streams, polls, and settles a four-seat room without update-depth loops', async () => {
    vi.useFakeTimers()
    const fixture = buildRoomFixture()
    let completed = false
    let maxSnapshotBytes = 0
    let maxPagePosts = 0
    groupsApi.getBotGroup.mockImplementation(() => {
      const group = structuredClone(makeLiveSnapshot(fixture, completed))
      maxSnapshotBytes = Math.max(maxSnapshotBytes, JSON.stringify(group).length)
      maxPagePosts = Math.max(maxPagePosts, group.posts.length)
      return Promise.resolve({ group })
    })
    groupsApi.getBotGroupItems.mockImplementation(() => Promise.resolve(
      structuredClone(makeLiveItems(fixture, completed)),
    ))
    chatApi.getChatHistory.mockImplementation((_hostId: string, id: string) => Promise.resolve(
      structuredClone(fixture.histories[id] ?? baseChatHistory(id)),
    ))
    const errors: unknown[][] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args)
    })
    try {
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)

      function RoomHarness() {
        const [summary, setSummary] = useState(() => groupSummaryFromSnapshot(makeLiveSnapshot(fixture, false)))
        return createElement('div', null,
          createElement(BotGroupWorkspace, {
            groupId: 'grp_team',
            localHostId: 'hst_local',
            entries: [],
            hosts: [],
            onOpenBotChat: vi.fn(),
            onGroupUpdated: (next: BotGroup) => { setSummary(groupSummaryFromSnapshot(next)) },
            onRequestRename: vi.fn(),
            onRequestDelete: vi.fn(),
            onBackToWorkbench: vi.fn(),
          }),
          createElement('div', { 'data-testid': 'sidebar-group-status' },
            groupRoomStatusLabel(deriveGroupRoomStatus(summary), translate)),
        )
      }

      await act(async () => { root?.render(createElement(RoomHarness)) })
      await flushFake(100)

      const workspace = container.querySelector<HTMLElement>('section[aria-label="Group workspace"]')
      expect(workspace).not.toBeNull()
      const firstPagePost = fixture.basePosts.length - LATEST_PAGE_LIMIT + 1
      expect(workspace!.textContent).toContain(`Post ${firstPagePost}`)
      expect(workspace!.textContent).toContain(`Reply ${firstPagePost}`)
      expect(maxPagePosts).toBeLessThanOrEqual(LATEST_PAGE_LIMIT)
      expect(maxSnapshotBytes).toBeLessThan(1 << 20)
      // Yancy is working (active turn + running worker), so the header and
      // the sidebar summary derived from the same snapshot agree.
      expect(workspace!.textContent).toContain('Working')
      expect(container.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('1 working')
      expect(workspace!.querySelector('[data-group-worker-strip]')?.textContent).toContain('Worker dispatch')

      const initialGroupCalls = groupsApi.getBotGroup.mock.calls.length
      const initialHistoryCalls = chatApi.getChatHistory.mock.calls.length
      const initialSessionCalls = sessionApi.getSession.mock.calls.length

      // Stream a burst of transcript deltas through Yancy's seat store.
      for (let index = 0; index < 24; index += 1) {
        await act(async () => {
          dispatchChatEvents('hst_local', [{
            sessionId: 'ses_yancy',
            type: 'message.delta',
            turnId: 'trn_live',
            ordinal: 0,
            data: { text: `Streaming token ${index} ` },
          }])
          await vi.advanceTimersByTimeAsync(15)
        })
      }
      await flushFake(500)
      expect(workspace!.textContent).toContain('Streaming token 23')

      // Advance several 10s safety polls and seat snapshot polls.
      const pollCount = 3
      for (let index = 0; index < pollCount; index += 1) {
        await flushFake(POLL_MS)
      }
      const groupCallsAfterPolls = groupsApi.getBotGroup.mock.calls.length
      const historyCallsAfterPolls = chatApi.getChatHistory.mock.calls.length
      const sessionCallsAfterPolls = sessionApi.getSession.mock.calls.length
      expect(groupCallsAfterPolls - initialGroupCalls).toBeGreaterThanOrEqual(pollCount)
      expect(groupCallsAfterPolls - initialGroupCalls).toBeLessThanOrEqual(pollCount + 2)
      expect(historyCallsAfterPolls - initialHistoryCalls).toBeLessThanOrEqual(2)
      expect(sessionCallsAfterPolls - initialSessionCalls).toBeLessThanOrEqual(4 * (pollCount + 2))
      expect(workspace!.textContent).toContain(`Post ${firstPagePost}`)
      expect(workspace!.textContent).toContain(`Reply ${firstPagePost}`)
      expect(workspace!.textContent).toContain('Streaming token 23')

      // Finish the turn: the group snapshot flips to idle with the completed
      // worker, and the seat transcript stores the settled reply.
      completed = true
      await act(async () => {
        dispatchChatEvents('hst_local', [
          {
            sessionId: 'ses_yancy',
            type: 'message.completed',
            turnId: 'trn_live',
            ordinal: 0,
            data: { messageId: 'm_live', text: FINAL_REPLY },
          },
          {
            sessionId: 'ses_yancy',
            type: 'turn.completed',
            turnId: 'trn_live',
            ordinal: 0,
            data: {},
          },
        ])
        await vi.advanceTimersByTimeAsync(POLL_MS)
      })
      await flushFake(500)

      expect(workspace!.textContent).toContain(FINAL_REPLY)
      expect(workspace!.textContent).toContain(`Post ${firstPagePost}`)
      expect(workspace!.textContent).toContain(`Reply ${firstPagePost}`)
      expect(workspace!.textContent).toContain('All members idle')
      expect(container.querySelector('[data-testid="sidebar-group-status"]')?.textContent).toBe('Idle')
      const strip = workspace!.querySelector('[data-group-worker-strip]')
      expect(strip?.textContent).toContain('Review: PR #102')
      expect(strip?.textContent).toContain('Recently finished')
      expect(strip?.textContent).toContain('Completed')
      expect(strip?.textContent).toContain('4m 48s')
      expect(strip?.textContent).not.toContain('Worker dispatch')
      expect(workspace!.querySelector('[data-group-worker-strip-row="wrk_live"]')
        ?.getAttribute('data-group-worker-strip-state')).toBe('recent')

      const finalGroupCalls = groupsApi.getBotGroup.mock.calls.length
      const finalHistoryCalls = chatApi.getChatHistory.mock.calls.length
      const depthErrors = errors.filter((args) => {
        const text = args.map(String).join(' ')
        return text.includes('Maximum update depth') || text.includes('React error #185')
      })
      expect(depthErrors).toEqual([])
      // No runaway request loop after settling.
      expect(finalGroupCalls - groupCallsAfterPolls).toBeLessThanOrEqual(3)
      expect(finalHistoryCalls - initialHistoryCalls).toBeLessThanOrEqual(6)
    } finally {
      spy.mockRestore()
    }
  }, 30_000)
})
