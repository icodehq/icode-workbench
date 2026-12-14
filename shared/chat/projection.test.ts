import { describe, expect, it } from 'vitest'

import { projectChat } from './projection'
import { EMPTY_CHAT_STATE } from './types'
import type { ChatRequest, ChatTurn } from '@shared/client/types/chat'

const turn: ChatTurn = {
  turnId: 'trn_1',
  state: 'completed',
  prompt: 'Fix the shipping rule',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:04.000Z',
}

const permission: ChatRequest = {
  requestId: 'req_1',
  turnId: 'trn_1',
  kind: 'permission',
  state: 'answered',
  payload: { title: 'Run command?', command: 'pnpm test' },
  response: { decision: 'allow' },
  createdAt: '2026-01-01T00:00:01.000Z',
}

const pending: ChatRequest = {
  requestId: 'req_2',
  turnId: 'trn_1',
  kind: 'question',
  state: 'pending',
  payload: { question: 'Which option?', options: [{ label: 'A' }] },
  createdAt: '2026-01-01T00:00:02.000Z',
}

describe('projectChat', () => {
  it('shows working while a sent prompt is still being accepted', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      pending: [{ id: 'p1', text: 'first message', attachments: [] }],
    })
    expect(projection.rows).toEqual([
      expect.objectContaining({ kind: 'user', text: 'first message', pending: true }),
    ])
    expect(projection.liveLine).toMatchObject({ label: 'working', reasoning: null })
  })

  it('prefers attachment refs and falls back to legacy attachment names', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [
        {
          ...turn,
          turnId: 'trn_refs',
          attachments: ['photo.png'],
          attachmentRefs: [{
            attachmentId: 'att_1', name: 'photo.png', mime: 'image/png', size: 3,
          }],
        },
        { ...turn, turnId: 'trn_legacy', prompt: '', attachments: ['old.png'] },
      ],
    })
    expect(projection.rows[0]).toMatchObject({
      kind: 'user',
      attachments: [{ attachmentId: 'att_1', name: 'photo.png', mime: 'image/png' }],
    })
    expect(projection.rows[1]).toMatchObject({
      kind: 'user',
      text: '',
      attachments: [{ name: 'old.png' }],
    })
  })

  it('shows a working indicator for a pending turn before the first item arrives', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{
        turnId: 'trn_pending', state: 'pending', prompt: 'first message',
        startedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    expect(projection.rows).toEqual([
      expect.objectContaining({ kind: 'user', id: 'user:trn_pending', text: 'first message' }),
    ])
    expect(projection.liveLine).toMatchObject({
      turnId: 'trn_pending', label: 'working', reasoning: null,
    })
  })

  it('projects turns, tools, files, reasoning and receipts in order', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        { id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Need a rule' }, updatedAt: 0 },
        { id: 'tool:t1', ordinal: 2, turnId: 'trn_1', kind: 'tool.started', payload: { toolCallId: 't1', name: 'Bash', command: 'pnpm test' }, status: 'completed', updatedAt: 0 },
        { id: 'file:t1', ordinal: 3, turnId: 'trn_1', kind: 'file.changed', payload: { path: 'src/a.ts', diff: '+a', additions: 1, deletions: 0 }, updatedAt: 0 },
        { id: 'message:m1', ordinal: 4, turnId: 'trn_1', kind: 'message.completed', payload: { text: 'Done' }, updatedAt: 0 },
      ],
      requests: [permission, pending],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual([
      'user', 'reasoning', 'tools', 'file', 'assistant', 'receipt',
    ])
    expect(projection.pendingRequests.map((request) => request.requestId)).toEqual(['req_2'])
    expect(projection.rows[2]).toMatchObject({
      kind: 'tools',
      items: [{ name: 'Bash', title: 'pnpm test', status: 'completed' }],
    })
    expect(projection.rows.find((row) => row.kind === 'file')).toMatchObject({ path: 'src/a.ts', additions: 1 })
    expect(projection.rows[5]).toMatchObject({ kind: 'receipt', title: 'Run command?', answer: 'allow' })
  })

  it('keeps the readable target across tool events and strips result quotes', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:a1', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'call_00_abc', name: 'Read', input: { file_path: 'src/a.ts' } },
          status: 'completed', updatedAt: 0,
        },
        {
          id: 'tool:a2', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'call_00_abc' },
          status: 'completed', updatedAt: 0,
        },
        {
          id: 'tool:b1', ordinal: 3, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'call_00_def', name: 'Bash', command: 'pnpm test' },
          status: 'completed', updatedAt: 0,
        },
        {
          id: 'tool:b2', ordinal: 4, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'call_00_def', result: '29 passed' },
          status: 'completed', updatedAt: 0,
        },
        {
          id: 'tool:c', ordinal: 5, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'call_00_ghi' },
          status: 'completed', updatedAt: 0,
        },
      ],
      requests: [],
    })
    const tools = projection.rows.find((row) => row.kind === 'tools')
    expect(tools).toMatchObject({
      items: [
        { name: 'Read', title: 'src/a.ts' },
        { name: 'Bash', title: 'pnpm test', output: '29 passed' },
        { name: 'Tool', title: '' },
      ],
    })
  })

  it('renders live deltas, failed turns and optimistic sends', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, state: 'failed', errorMessage: 'boom' }],
      streaming: { trn_1: 'partial' },
      reasoning: { trn_1: 'thinking' },
      pending: [{ id: 'p1', text: 'Queued locally' }],
    })
    expect(projection.rows.some((row) => row.kind === 'assistant' && row.text === 'partial')).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'reasoning')).toBe(false)
    expect(projection.liveLine).toEqual({ turnId: 'pending', label: 'working', reasoning: null })
    expect(projection.rows.some((row) => row.kind === 'notice' && row.message === 'boom')).toBe(true)
    expect(projection.rows.some((row) => row.kind === 'user' && row.pending === true)).toBe(true)
  })

  it('puts live reasoning on the activity line instead of a row', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, state: 'streaming', endedAt: null }],
      streaming: { trn_1: 'partial answer' },
      reasoning: { trn_1: 'thinking it through' },
    })
    expect(projection.liveLine).toEqual({
      turnId: 'trn_1',
      label: 'thinking',
      reasoning: { text: 'thinking it through', key: 'reasoning:trn_1' },
    })
    expect(projection.rows.at(-1)).toMatchObject({
      kind: 'assistant',
      text: 'partial answer',
      paceKey: 'stream:trn_1',
      streaming: true,
    })
  })

  it('shows a working line for an active turn without reasoning', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, state: 'streaming', endedAt: null }],
    })
    expect(projection.liveLine).toEqual({ turnId: 'trn_1', label: 'working', reasoning: null })
  })
})
