import { describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupMember, BotGroupTurn } from '@shared/client/types/group'
import type { Harness } from '@shared/client/types/harness'
import { EMPTY_CHAT_STATE, chatItemViewFrom } from '@shared/chat/types'
import {
  buildGroupItemsView,
  buildGroupQueueView,
  projectGroupTurn,
  type GroupSeatView,
} from './group-view-model'

const STAMP = '2026-12-01T10:00:00.000Z'

function member(index: number): BotGroupMember {
  return {
    id: `gmem_${index}`, botHostId: 'hst_1', botId: `bot_${index}`, name: `Member ${index}`,
    role: 'Member', avatarShape: 'orb', avatarColor: 'ink', hostName: 'Dev',
    hostOnline: true, presence: 'working', sessionId: `ses_${index}`,
    joinedAt: STAMP,
  }
}

function turn(index: number, turnIndex: number, overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  const operationId = `trn_${index}_${turnIndex}`
  return {
    id: `gturn_${index}_${turnIndex}`, postId: `gpost_${turnIndex}`, groupId: 'grp_1',
    memberId: `gmem_${index}`, memberName: `Member ${index}`, memberRole: 'Member',
    avatarShape: 'orb', avatarColor: 'ink', depth: 0, attempt: 1,
    status: turnIndex === 0 ? 'running' : 'completed', triggerKind: 'mention',
    operationId, hostTurnId: operationId, sessionId: `ses_${index}`,
    startedAt: STAMP, endedAt: turnIndex === 0 ? undefined : '2026-12-01T10:00:12.000Z',
    createdAt: STAMP, updatedAt: '2026-12-01T10:00:12.000Z',
    ...overrides,
  }
}

function seat(index: number, turns: BotGroupTurn[], items: ReturnType<typeof chatItemViewFrom>[]): GroupSeatView {
  return {
    memberId: `gmem_${index}`,
    state: {
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: turns.map((entry) => ({
        turnId: entry.operationId ?? entry.id,
        state: entry.status === 'running' ? 'streaming' : 'completed',
        prompt: '',
        startedAt: STAMP,
        endedAt: entry.status === 'running' ? null : '2026-12-01T10:00:12.000Z',
      })),
      items,
      streaming: { [`trn_${index}_0`]: 'live answer' },
      supportsTaskStop: true,
    },
    viewModel: null,
    session: null,
    harness: { id: 'claude', label: 'Claude Code', capabilities: { chatSteer: true } } as Harness,
  }
}

describe('group turn projection scale smoke', () => {
  it('projects four seats with long histories without cross-turn contamination', () => {
    const members = [member(0), member(1), member(2), member(3)]
    const turns = members.flatMap((_, index) => [turn(index, 0), turn(index, 1), turn(index, 2)])
    const posts = [0, 1, 2].map((turnIndex) => ({
      id: `gpost_${turnIndex}`, groupId: 'grp_1', seq: turnIndex + 1, text: `Post ${turnIndex}`,
      handoffLimitReached: false, attachments: [], createdAt: STAMP, receipts: [],
      turns: members.map((_, index) => turns[index * 3 + turnIndex]!),
    }))
    const group: BotGroup = {
      id: 'grp_1', name: 'Scale room', hostId: 'hst_1', hostName: 'Dev', hostOnline: true,
      folder: 'group-scale', workspacePath: '/ws', stopped: false, replyMode: { kind: 'mentions' },
      localMemberCount: 4, createdAt: STAMP, updatedAt: STAMP,
      members, posts, pendingRequests: [],
      files: [],
    }
    const seats = new Map<string, GroupSeatView>()
    for (let index = 0; index < members.length; index += 1) {
      const seatTurns = turns.filter((entry) => entry.memberId === `gmem_${index}`)
      const items = seatTurns.flatMap((entry, turnIndex) =>
        Array.from({ length: 240 }, (_, itemIndex) => chatItemViewFrom({
          ordinal: turnIndex * 240 + itemIndex + 1,
          turnId: entry.operationId ?? entry.id,
          kind: itemIndex % 3 === 0 ? 'tool.completed' : 'message.completed',
          payload: itemIndex % 3 === 0
            ? { toolCallId: `t_${index}_${turnIndex}_${itemIndex}`, name: 'Read', path: `file-${itemIndex}.ts`, output: 'x' }
            : { messageId: `m_${index}_${turnIndex}_${itemIndex}`, text: `seat ${index} turn ${turnIndex} item ${itemIndex}` },
          createdAt: STAMP,
          updatedAt: STAMP,
        })),
      )
      seats.set(`gmem_${index}`, seat(index, seatTurns, items))
    }

    const started = performance.now()
    const projections = turns.map((entry) => projectGroupTurn(entry, seats.get(entry.memberId), Date.now()))
    const items = buildGroupItemsView(group, seats, { now: Date.now() })
    const queue = buildGroupQueueView(group, seats)
    const elapsed = performance.now() - started

    expect(projections).toHaveLength(12)
    expect(items.recent.length).toBeGreaterThan(0)
    expect(queue.count).toBe(0)
    const rowIds = projections.flatMap((projection) => projection.rows.map((row) => row.id))
    expect(new Set(rowIds).size).toBe(rowIds.length)
    expect(rowIds.every((id) => id.startsWith('gturn:'))).toBe(true)
    expect(projections.every((projection) => projection.rows.length > 0)).toBe(true)
    for (let index = 0; index < turns.length; index += 1) {
      const projection = projections[index]!
      const memberIndex = Math.floor(index / 3)
      const turnIndex = index % 3
      const assistantText = projection.rows
        .filter((row): row is Extract<typeof row, { kind: 'assistant' }> => row.kind === 'assistant')
        .map((row) => row.text)
      for (const text of assistantText) {
        const match = /seat (\d+) turn (\d+) item/.exec(text)
        if (match === null) continue
        expect(Number(match[1])).toBe(memberIndex)
        expect(Number(match[2])).toBe(turnIndex)
      }
    }
    expect(elapsed).toBeLessThan(4000)
  })
})
