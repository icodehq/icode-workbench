import { describe, expect, it } from 'vitest'

import type { ChatBackgroundTask, ChatRequest, ChatTurn } from '@shared/client/types/chat'
import type { Harness } from '@shared/client/types/harness'
import type { Session } from '@shared/client/types/session'

import { EMPTY_CHAT_STATE, type ChatItemView, type ChatTranscriptState } from './types'
import {
  buildChatViewModel,
  contextUsageFromTurns,
  selectCurrentTaskRun,
  summarizeTurns,
} from './view-model'

const session: Session = {
  id: 'ses_1',
  worktreeId: 'wt_1',
  title: 'Fix chat',
  kind: 'chat',
  harness: 'codex',
  providerId: '',
  permissionMode: 'ask',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const harness: Harness = {
  id: 'codex',
  label: 'Codex',
  group: 'primary',
  status: 'available',
  capabilities: {
    hook: false,
    program: true,
    title: true,
    plugin: false,
    chat: true,
    chatSteer: true,
    chatPermissionModes: ['ask', 'auto', 'full-access'],
  },
}

const turn = (overrides: Partial<ChatTurn> = {}): ChatTurn => ({
  turnId: 'trn_1',
  state: 'completed',
  prompt: 'hello',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:04.000Z',
  ...overrides,
})

const task = (overrides: Partial<ChatBackgroundTask> = {}): ChatBackgroundTask => ({
  id: 'task_1',
  taskId: 'task_1',
  kind: 'command',
  label: 'pnpm test',
  state: 'working',
  startedAt: 1_000,
  backgrounded: true,
  ...overrides,
})

const taskItem = (ordinal: number, value: ChatBackgroundTask): ChatItemView => ({
  id: 'background-task:' + value.id,
  ordinal,
  turnId: 'trn_1',
  kind: 'background_task.updated',
  payload: value,
  createdAt: ordinal,
  updatedAt: ordinal,
})

const stateWith = (overrides: Partial<ChatTranscriptState> = {}): ChatTranscriptState => ({
  ...EMPTY_CHAT_STATE,
  phase: 'ready',
  ...overrides,
})

describe('chat activity derivation', () => {
  it('derives working, waiting, idle and monitoring states from real session/chat data', () => {
    const working = buildChatViewModel({
      state: stateWith({
        turns: [turn({ state: 'streaming', endedAt: null })],
        items: [taskItem(1, task({ state: 'monitoring', startedAt: 1_000 }))],
      }),
      session,
      harness,
    })
    expect(working.session.activity).toMatchObject({
      state: 'working',
      labelKey: 'Working',
      monitoring: true,
      noteKey: '1 background task monitoring',
    })

    const waiting = buildChatViewModel({
      state: stateWith({
        turns: [turn({ state: 'waiting_input', endedAt: null })],
        requests: [{
          requestId: 'req_1',
          turnId: 'trn_1',
          kind: 'permission',
          state: 'pending',
          payload: { title: 'Run tests?' },
          createdAt: '2026-01-01T00:00:01.000Z',
        }],
      }),
      session,
      harness,
    })
    expect(waiting.session.activity).toMatchObject({
      state: 'waiting',
      labelKey: 'Waiting for approval',
      attentionKind: 'permission',
    })

    const question = buildChatViewModel({
      state: stateWith({
        turns: [turn({ state: 'waiting_input', endedAt: null })],
        requests: [{
          requestId: 'req_q',
          turnId: 'trn_1',
          kind: 'question',
          state: 'pending',
          payload: { question: 'Which?' },
          createdAt: '2026-01-01T00:00:01.000Z',
        }],
      }),
      session,
      harness,
    })
    expect(question.session.activity).toMatchObject({
      state: 'waiting',
      labelKey: 'Waiting for an answer',
      attentionKind: 'question',
    })

    const idle = buildChatViewModel({
      state: stateWith({
        turns: [turn()],
        items: [taskItem(1, task({ state: 'done', settledAt: 2_000 }))],
      }),
      session,
      harness,
    })
    expect(idle.session.activity).toMatchObject({
      state: 'idle',
      labelKey: 'Idle',
      monitoring: false,
      noteKey: 'last turn completed · 1 background task finished',
    })

    const failed = buildChatViewModel({
      state: stateWith({ turns: [turn({ state: 'failed', errorMessage: 'boom' })] }),
      session,
      harness,
    })
    expect(failed.session.activity).toMatchObject({
      state: 'idle',
      labelKey: 'Idle',
      noteKey: 'Finished with errors',
      outcome: 'failed',
    })
  })

  it('keeps the host waiting attention when no chat request is loaded', () => {
    const waiting = buildChatViewModel({
      state: stateWith(),
      session: {
        ...session,
        activity: {
          state: 'waiting',
          toolName: null,
          unread: false,
          outcome: null,
          since: 1_000,
          source: 'hook',
          prompt: null,
          message: null,
          attentionKind: 'permission',
          subagents: [],
        },
      },
      harness,
    })
    expect(waiting.session.activity).toMatchObject({
      state: 'waiting',
      labelKey: 'Waiting for approval',
      source: 'session',
    })
  })

  it('derives Idle immediately when a live session host activity is stale working after Stop', () => {
    const cancelled = buildChatViewModel({
      state: stateWith({
        turns: [turn({ turnId: 'trn_stop', state: 'cancelled', endedAt: null })],
        items: [taskItem(1, task({ state: 'done', settledAt: 2_000 }))],
      }),
      session: {
        ...session,
        activity: {
          state: 'working',
          toolName: null,
          unread: false,
          outcome: null,
          since: 1_000,
          source: 'chat',
          prompt: null,
          message: null,
          attentionKind: null,
          subagents: [],
        },
      },
      harness,
    })
    expect(cancelled.session.activity).toMatchObject({
      state: 'idle',
      labelKey: 'Idle',
    })
  })

  it('maps stopped and failed session lifecycle states for the header pill', () => {
    const stopped = buildChatViewModel({
      state: stateWith(),
      session: { ...session, state: 'exited' },
      harness,
    })
    expect(stopped.session.activity).toMatchObject({ state: 'stopped', labelKey: 'Stopped' })
    const failed = buildChatViewModel({
      state: stateWith(),
      session: { ...session, state: 'failed' },
      harness,
    })
    expect(failed.session.activity).toMatchObject({ state: 'failed', labelKey: 'Failed' })
  })
})

describe('context usage normalization', () => {
  it('reads real Codex used tokens and context window from turn usage', () => {
    const usage = contextUsageFromTurns([
      turn({
        usage: {
          last: { totalTokens: 16_000 },
          modelContextWindow: 200_000,
        },
      }),
    ])
    expect(usage).toEqual({
      usedTokens: 16_000,
      windowTokens: 200_000,
      percent: 8,
    })
  })

  it('returns null when the payload has no real context window', () => {
    expect(contextUsageFromTurns([
      turn({ usage: { input_tokens: 10, output_tokens: 2 } }),
    ])).toBeNull()
    expect(contextUsageFromTurns([
      turn({ usage: { last: { totalTokens: 16_000 } } }),
    ])).toBeNull()
    expect(contextUsageFromTurns([turn({ usage: { modelContextWindow: 0 } })])).toBeNull()
    expect(contextUsageFromTurns([turn({ usage: 'not-json' })])).toBeNull()
  })

  it('uses the newest turn that carries parseable usage and clamps the ring', () => {
    const usage = contextUsageFromTurns([
      turn({ turnId: 'trn_old', startedAt: '2026-01-01T00:00:00.000Z', usage: { last: { totalTokens: 10 }, modelContextWindow: 100 } }),
      turn({ turnId: 'trn_mid', startedAt: '2026-01-01T00:01:00.000Z', usage: { last: { total_tokens: 250 }, model_context_window: 200 } }),
      turn({ turnId: 'trn_new', startedAt: '2026-01-01T00:02:00.000Z', usage: { input_tokens: 1 } }),
    ])
    expect(usage).toEqual({ usedTokens: 250, windowTokens: 200, percent: 100 })
  })

  it('exposes no ring when no turn carries usage', () => {
    const view = buildChatViewModel({
      state: stateWith({ turns: [turn()] }),
      session,
      harness,
    })
    expect(view.context.usage).toBeNull()
  })
})

describe('background task dock run selection', () => {
  it('keeps active and settled tasks from the current run', () => {
    const tasks = selectCurrentTaskRun([
      taskItem(1, task({ id: 'a', taskId: 'a', state: 'working' })),
      taskItem(2, task({ id: 'b', taskId: 'b', state: 'working' })),
      taskItem(3, task({ id: 'b', taskId: 'b', state: 'done', settledAt: 2_000 })),
    ])
    expect(tasks.map((entry) => [entry.id, entry.state])).toEqual([
      ['a', 'working'],
      ['b', 'done'],
    ])
  })

  it('starts a fresh run when a new task becomes active after the old run settled', () => {
    const tasks = selectCurrentTaskRun([
      taskItem(1, task({ id: 'a', taskId: 'a', state: 'working' })),
      taskItem(2, task({ id: 'a', taskId: 'a', state: 'done', settledAt: 2_000 })),
      taskItem(3, task({ id: 'b', taskId: 'b', state: 'monitoring', startedAt: 3_000 })),
    ])
    expect(tasks.map((entry) => entry.id)).toEqual(['b'])
  })

  it('does not accumulate old done tasks across a new run but keeps transcript items intact', () => {
    const items = [
      taskItem(1, task({ id: 'a', taskId: 'a', state: 'done', settledAt: 2_000 })),
      taskItem(2, task({ id: 'b', taskId: 'b', state: 'working', startedAt: 3_000 })),
    ]
    const view = buildChatViewModel({
      state: stateWith({ turns: [turn()], items }),
      session,
      harness,
    })
    expect(view.work.dockTasks.map((entry) => entry.id)).toEqual(['b'])
    expect(view.transcript.rows.some((row) => row.kind === 'background-task' && row.task.id === 'a')).toBe(true)
    expect(view.transcript.rows.some((row) => row.kind === 'background-task' && row.task.id === 'b')).toBe(true)
  })

  it('keeps a concurrently active run when one task settles and its item ordinal is older', () => {
    const tasks = selectCurrentTaskRun([
      taskItem(1, task({ id: 'a', taskId: 'a', state: 'done', startedAt: 1_000, settledAt: 2_000 })),
      taskItem(2, task({ id: 'b', taskId: 'b', state: 'working', startedAt: 1_000 })),
    ])
    expect(tasks.map((entry) => [entry.id, entry.state])).toEqual([
      ['a', 'done'],
      ['b', 'working'],
    ])
  })

  it('retires settled tasks from an earlier run once a later run starts and settles', () => {
    const tasks = selectCurrentTaskRun([
      taskItem(1, task({ id: 'a', taskId: 'a', state: 'done', startedAt: 1_000, settledAt: 2_000 })),
      taskItem(2, task({ id: 'b', taskId: 'b', state: 'done', startedAt: 3_000, settledAt: 4_000 })),
    ])
    expect(tasks.map((entry) => entry.id)).toEqual(['b'])
  })

  it('excludes agent tasks represented by a subagent and ambient/skipTranscript tasks', () => {
    const items = [
      taskItem(1, task({ id: 'agent_task', taskId: 'agent_task', kind: 'agent', agentId: 'agent_1' })),
      taskItem(2, task({ id: 'ambient', taskId: 'ambient', ambient: true })),
      taskItem(3, task({ id: 'skip', taskId: 'skip', skipTranscript: true })),
      taskItem(4, task({ id: 'shell', taskId: 'shell', kind: 'command' })),
    ]
    expect(selectCurrentTaskRun(items, new Set(['agent_1'])).map((entry) => entry.id)).toEqual(['shell'])
  })
})

describe('shared session view-model contract', () => {
  it('derives turns, queue actions and request receipts without container concepts', () => {
    const requests: ChatRequest[] = [
      {
        requestId: 'req_old',
        turnId: 'trn_1',
        kind: 'permission',
        state: 'answered',
        payload: { title: 'Old' },
        response: { decision: 'allow' },
        createdAt: '2026-01-01T00:00:00.000Z',
        resolvedAt: '2026-01-01T00:00:01.000Z',
      },
      {
        requestId: 'req_new',
        turnId: 'trn_1',
        kind: 'question',
        state: 'answered',
        payload: { question: 'Newest?' },
        response: { answers: ['A'] },
        createdAt: '2026-01-01T00:00:02.000Z',
        resolvedAt: '2026-01-01T00:00:03.000Z',
      },
    ]
    const view = buildChatViewModel({
      state: stateWith({
        turns: [turn(), turn({ turnId: 'trn_2', state: 'waiting_input', endedAt: null })],
        requests,
        queue: [{ queueId: 'que_1', position: 1, text: 'later', createdAt: '2026-01-01T00:00:04.000Z' }],
      }),
      session,
      harness,
    })
    expect(view.turns.all.map((entry) => entry.state)).toEqual(['completed', 'waiting'])
    expect(view.turns.active?.turnId).toBe('trn_2')
    expect(view.requests.pending).toEqual([])
    expect(view.requests.latestResolved?.requestId).toBe('req_new')
    expect(view.queue).toMatchObject({ count: 1, busy: true, canSteer: true, canSendNow: false })
    expect(view.transcript.pendingRequests).toEqual([])
    expect(view.transcript.rows.filter((row) => row.kind === 'receipt')).toEqual([])
    expect(Object.keys(view)).toEqual([
      'session', 'transcript', 'turns', 'work', 'queue', 'requests', 'context', 'composer',
    ])
    expect(view).not.toHaveProperty('workers')
    expect(view).not.toHaveProperty('bot')
    expect(view).not.toHaveProperty('worktree')
  })

  it('allows send-now only when no turn is active and gates steer on capability', () => {
    const queue = [{ queueId: 'que_1', position: 1, text: 'later', createdAt: '2026-01-01T00:00:04.000Z' }]
    const idle = buildChatViewModel({
      state: stateWith({ turns: [turn()], queue }),
      session,
      harness,
    })
    expect(idle.queue).toMatchObject({ busy: false, canSteer: false, canSendNow: true })

    const busyWithoutSteer = buildChatViewModel({
      state: stateWith({ turns: [turn({ state: 'streaming', endedAt: null })], queue }),
      session,
      harness: { ...harness, capabilities: { ...harness.capabilities, chatSteer: false } },
    })
    expect(busyWithoutSteer.queue).toMatchObject({ busy: true, canSteer: false, canSendNow: false })
  })

  it('summarizes turn states into the conceptual running/waiting/completed/failed/cancelled set', () => {
    expect(summarizeTurns([
      turn({ turnId: 'a', state: 'pending', endedAt: null }),
      turn({ turnId: 'b', state: 'streaming', endedAt: null }),
      turn({ turnId: 'c', state: 'waiting_input', endedAt: null }),
      turn({ turnId: 'd', state: 'completed' }),
      turn({ turnId: 'e', state: 'failed' }),
      turn({ turnId: 'f', state: 'cancelled' }),
    ]).map((entry) => entry.state)).toEqual([
      'running', 'running', 'waiting', 'completed', 'failed', 'cancelled',
    ])
  })
})
