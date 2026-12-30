import { describe, expect, it } from 'vitest'

import { EMPTY_CHAT_STATE, type ChatTranscriptState } from '@shared/chat/types'
import { buildChatViewModel } from '@shared/chat/view-model'
import type { Harness } from '@shared/client/types/harness'
import type { BotGroup, BotGroupTurn } from '@shared/client/types/group'
import {
  buildGroupApprovalView,
  buildGroupItemsView,
  buildGroupQueueView,
  buildGroupStatusView,
  groupStatusNote,
  projectGroupTurn,
  type GroupSeatView,
} from './group-view-model'

function turn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: 'gturn_1', postId: 'gpost_1', groupId: 'grp_1', memberId: 'gmem_nova',
    memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
    depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
    operationId: 'trn_1', hostTurnId: 'trn_1', sessionId: 'ses_1',
    createdAt: '2026-12-01T10:00:00.000Z', startedAt: '2026-12-01T10:00:01.000Z',
    endedAt: '2026-12-01T10:00:13.000Z', updatedAt: '2026-12-01T10:00:13.000Z',
    ...overrides,
  }
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_1', hostName: 'Dev', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/ws', stopped: false,
    replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1, revision: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [{
      id: 'gmem_nova', botHostId: 'hst_1', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Dev', hostOnline: true,
      presence: 'idle', sessionId: 'ses_1', joinedAt: '2026-12-01T10:00:00.000Z',
    }],
    posts: [{
      id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova plan', handoffLimitReached: false,
      createdAt: '2026-12-01T10:00:00.000Z', attachments: [], turns: [turn()], receipts: [],
    }],
    pendingRequests: [], files: [],
    ...overrides,
  }
}

const liveHarness = { id: 'claude', capabilities: { chatSteer: true } } as Harness

function seatWithState(state: ChatTranscriptState, harness: Harness | null = liveHarness): GroupSeatView {
  return {
    memberId: 'gmem_nova',
    state,
    viewModel: buildChatViewModel({ state, session: null, harness }),
    session: null,
    harness,
  }
}

function turnState(overrides: Partial<ChatTranscriptState> = {}): ChatTranscriptState {
  return {
    ...EMPTY_CHAT_STATE,
    phase: 'ready',
    turns: [{
      turnId: 'trn_1', state: 'completed', prompt: 'room wake prompt',
      startedAt: '2026-12-01T10:00:01.000Z', endedAt: '2026-12-01T10:00:13.000Z',
    }],
    items: [
      {
        id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed',
        payload: { text: 'thinking', durationMs: 900 },
        createdAt: 1, updatedAt: 1,
      },
      {
        id: 'tool:t1', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
        payload: { toolCallId: 't1', name: 'Read', input: { path: 'a.ts' }, status: 'completed' },
        createdAt: 2, updatedAt: 2,
      },
      {
        id: 'message:m1', ordinal: 3, turnId: 'trn_1', kind: 'message.completed',
        payload: { messageId: 'm1', text: 'Plan ready.' },
        createdAt: 3, updatedAt: 3,
      },
    ],
    ...overrides,
  }
}

describe('projectGroupTurn', () => {
  it('projects live deltas when the wake pre-created the seat turn without turn.started', () => {
    const active = turn({
      status: 'running', replyText: '', startedAt: '2026-12-01T10:00:10.000Z', endedAt: undefined,
    })
    const state: ChatTranscriptState = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [],
      streaming: { trn_1: 'Partial live ' },
      items: [{
        id: 'file:f1', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: { toolCallId: 'f1', path: 'src/a.ts', changeKind: 'edited', diff: '+a', additions: 1, deletions: 0 },
        createdAt: 1, updatedAt: 1,
      }],
    }
    const projection = projectGroupTurn(active, seatWithState(state))
    expect(projection.source).toBe('live')
    expect(projection.status).toBe('working')
    expect(projection.rows.some((row) => row.kind === 'assistant' && row.text === 'Partial live ')).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'file')).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'turn-status')).toBe(true)
  })

  it('projects live seat rows through the shared projection without the wake prompt', () => {
    const projection = projectGroupTurn(turn(), seatWithState(turnState()))
    expect(projection.source).toBe('live')
    expect(projection.status).toBe('completed')
    expect(projection.rows.some((row) => row.kind === 'user')).toBe(false)
    expect(projection.rows.some((row) => row.kind === 'turn-fold')).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'assistant' && row.text === 'Plan ready.')).toBe(true)
    const ids = projection.rows.map((row) => row.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => id.startsWith('gturn:gturn_1:'))).toBe(true)
  })

  it('formats group file rows with the room workspace root while keeping raw paths', () => {
    const root = '/home/u/.icode/host/hst_1/bots/group-release-room'
    const raw = `${root}/notes/plan.md`
    const state = turnState({
      items: [{
        id: 'file:f1', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: { toolCallId: 'f1', path: raw, changeKind: 'edited', diff: '-a\n+b', additions: 1, deletions: 0 },
        createdAt: 1, updatedAt: 1,
      }],
    })
    const projection = projectGroupTurn(turn(), seatWithState(state), Date.now(), root)
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      path: raw,
      displayPath: 'notes/plan.md',
      absolutePath: raw,
    }])
  })

  it('shows live compacting/waiting status from the seat state', () => {
    const activeTurn = turn({ status: 'running', endedAt: undefined, operationId: 'trn_live', hostTurnId: 'trn_live' })
    const state: ChatTranscriptState = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ turnId: 'trn_live', state: 'streaming', prompt: '', startedAt: '2026-12-01T10:00:01.000Z' }],
      compacting: { trn_live: true },
    }
    const projection = projectGroupTurn(activeTurn, seatWithState(state))
    expect(projection.status).toBe('compacting')
    expect(projection.liveLine?.label).toBe('compacting')
  })

  it('uses the frozen journal when the seat is unreadable and marks truncation', () => {
    const frozenTurn = turn({
      frozen: {
        truncated: true,
        turn: {
          turnId: 'trn_1', state: 'completed', prompt: '',
          startedAt: '2026-12-01T10:00:01.000Z', endedAt: '2026-12-01T10:00:13.000Z',
        },
        items: [
          {
            ordinal: 1, turnId: 'trn_1', kind: 'message.completed',
            payload: { messageId: 'm1', text: 'Frozen reply.' },
            createdAt: '2026-12-01T10:00:10.000Z', updatedAt: '2026-12-01T10:00:10.000Z',
          },
        ],
      },
      replyText: 'saved reply',
    })
    const projection = projectGroupTurn(frozenTurn, undefined)
    expect(projection.source).toBe('frozen')
    expect(projection.frozen).toBe(true)
    expect(projection.frozenTruncated).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'assistant' && row.text === 'Frozen reply.')).toBe(true)
  })

  it('falls back to saved replyText and flags it unreadable without fake details', () => {
    const projection = projectGroupTurn(turn({ replyText: 'Only saved text' }), undefined)
    expect(projection.source).toBe('reply')
    expect(projection.unreadable).toBe(true)
    expect(projection.rows).toHaveLength(1)
    expect(projection.rows[0]).toMatchObject({ kind: 'assistant', text: 'Only saved text' })
  })

  it('exposes steered, removed queue, paused and member removed states', () => {
    expect(projectGroupTurn(turn({ outcome: 'steered' }), undefined).status).toBe('steered')
    expect(projectGroupTurn(turn({
      status: 'cancelled', outcome: 'removed_queue', queueRemoved: true,
    }), undefined).status).toBe('removed_queue')
    expect(projectGroupTurn(turn({ status: 'queued', paused: true }), undefined).status).toBe('paused')
    expect(projectGroupTurn(turn({ status: 'cancelled', memberRemoved: true }), undefined).status)
      .toBe('member_removed')
  })
})

describe('buildGroupQueueView', () => {
  it('groups queued turns per seat with busy/canSteer/paused flags', () => {
    const set = group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova first', handoffLimitReached: false,
        createdAt: '2026-12-01T10:00:00.000Z', attachments: [], receipts: [],
        turns: [
          turn({ id: 'gturn_active', status: 'running', endedAt: undefined }),
          turn({ id: 'gturn_q', status: 'queued', paused: true }),
        ],
      }],
    })
    const queue = buildGroupQueueView(set, new Map([['gmem_nova', seatWithState(EMPTY_CHAT_STATE)]]))
    expect(queue.count).toBe(1)
    expect(queue.seats).toHaveLength(1)
    expect(queue.seats[0]).toMatchObject({
      memberId: 'gmem_nova', busy: true, canSteer: true, canSendNow: false,
      pause: expect.objectContaining({ reason: 'stopped' }),
    })
    expect(queue.seats[0]!.items[0]).toMatchObject({ queueId: 'gturn_q', text: '@Nova first', paused: true })
  })

  it('is empty when nothing is queued', () => {
    expect(buildGroupQueueView(group(), undefined)).toEqual({ seats: [], count: 0, pause: null })
  })
})

describe('buildGroupApprovalView', () => {
  it('maps pending requests to shared request cards and collect receipts', () => {
    const value = group({
      pendingRequests: [{
        turnId: 'gturn_1', postId: 'gpost_1', memberId: 'gmem_nova', memberName: 'Nova',
        sessionId: 'ses_1',
        request: { requestId: 'req_1', kind: 'question', payload: { question: 'Which?' } },
        createdAt: '2026-12-01T10:00:00.000Z',
      }],
    })
    value.posts[0]!.receipts = [{
      id: 'grct_1', postId: 'gpost_1', turnId: 'gturn_1', requestId: 'req_0',
      kind: 'approval', memberName: 'Nova', detail: 'pnpm test', decision: 'Allow once',
      actor: 'You', createdAt: '2026-12-01T09:59:00.000Z',
    }]
    const view = buildGroupApprovalView(value)
    expect(view.pending[0]!.request).toMatchObject({ requestId: 'req_1', kind: 'question', state: 'pending' })
    expect(view.receipts).toHaveLength(1)
  })
})

describe('buildGroupItemsView', () => {
  it('aggregates needs you, workers, background tasks and recent turns with member filtering', () => {
    const seat = seatWithState({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      items: [
        {
          id: 'background-task:task_1', ordinal: 1, turnId: 'trn_1', kind: 'background_task.updated',
          payload: {
            id: 'task_1', taskId: 'task_1', kind: 'command', label: 'Watch release',
            state: 'monitoring', startedAt: 1,
          },
          createdAt: 1, updatedAt: 1,
        },
      ],
    })
    const value = group({
      members: [
        { ...group().members[0]!, activeWorkers: [{
          id: 'wrk_1', title: 'Fix login', status: 'running', updatedAt: '2026-12-01T10:00:00.000Z',
        }] },
      ],
    })
    const items = buildGroupItemsView(value, new Map([['gmem_nova', seat]]), { memberId: 'gmem_nova' })
    expect(items.workers.map((entry) => entry.worker.id)).toEqual(['wrk_1'])
    expect(items.background.map((entry) => entry.task.label)).toEqual(['Watch release'])
    expect(items.recent[0]).toMatchObject({ memberName: 'Nova', status: 'completed' })
    expect(buildGroupItemsView(value, new Map([['gmem_nova', seat]]), { memberId: 'other' }).workers).toEqual([])
  })
})

describe('buildGroupStatusView', () => {
  const translate = (key: string, vars?: Record<string, string | number>): string => (
    key.replace(/\{(\w+)\}/gu, (match, name: string) => (
      vars?.[name] === undefined ? match : String(vars[name])
    ))
  )
  it('derives waiting, working, idle and notes from members and seats', () => {
    const waiting = buildGroupStatusView(group({
      pendingRequests: [{
        turnId: 'gturn_1', postId: 'gpost_1', memberId: 'gmem_nova', memberName: 'Nova',
        request: { requestId: 'req_1', kind: 'permission', payload: {} },
        createdAt: '2026-12-01T10:00:00.000Z',
      }],
    }), undefined)
    expect(waiting.state).toBe('waiting')
    expect(groupStatusNote(waiting, translate)).toContain('Nova need you')

    const working = buildGroupStatusView(group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: 'x', handoffLimitReached: false,
        createdAt: '2026-12-01T10:00:00.000Z', attachments: [], receipts: [],
        turns: [turn({ status: 'running', endedAt: undefined })],
      }],
    }), new Map([['gmem_nova', seatWithState({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      items: [{
        id: 'background-task:t', ordinal: 1, turnId: 'trn_1', kind: 'background_task.updated',
        payload: { id: 't', kind: 'command', label: 'Watch', state: 'monitoring', startedAt: 1 },
        createdAt: 1, updatedAt: 1,
      }],
    })]]))
    expect(working.state).toBe('working')
    expect(groupStatusNote(working, translate)).toContain('1 background task monitoring')

    const idle = buildGroupStatusView(group({
      posts: [{ ...group().posts[0]!, turns: [turn()] }],
    }), undefined)
    expect(idle.state).toBe('idle')
    expect(groupStatusNote(idle, translate)).toBe('All members idle')
    expect(buildGroupStatusView(group({ hostOnline: false }), undefined).state).toBe('offline')
  })
})
