import { describe, expect, it } from 'vitest'

import { projectChat, projectChatTurn, projectSubagentChat, scopedChatStateForTurn } from './projection'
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
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'turn-status'])
    expect(projection.rows[0]).toMatchObject({ kind: 'user', id: 'user:trn_pending', text: 'first message' })
    expect(projection.rows[1]).toMatchObject({
      kind: 'turn-status', turnId: 'trn_pending', state: 'working',
    })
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
      'user', 'turn-fold', 'turn-diff', 'assistant',
    ])
    expect(projection.pendingRequests.map((request) => request.requestId)).toEqual(['req_2'])
    expect(projection.rows[1]).toMatchObject({ kind: 'turn-fold', durationMs: 4000 })
    const folded = projection.rows[1]
    expect(folded?.kind === 'turn-fold' ? folded.rows : []).toMatchObject([{
      kind: 'work',
      entries: [
        { kind: 'thought', thought: { text: 'Need a rule' } },
        { kind: 'tool', tool: { name: 'Bash', title: 'pnpm test', status: 'completed' } },
      ],
    }])
    expect(projection.rows.find((row) => row.kind === 'turn-diff')).toMatchObject({
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
      additions: 1,
      deletions: 0,
    })
  })

  it('renders landed edit tool calls as visible diff rows instead of generic tools', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_1', name: 'Edit',
            input: { file_path: 'src/a.ts', old_string: 'one\ntwo', new_string: 'one\nTWO' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_1', isError: false, result: 'updated' },
          updatedAt: 0,
        },
      ],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'turn-diff'])
    expect(projection.rows[1]).toMatchObject({
      kind: 'turn-diff',
      files: [{
        id: 'file:edit_1',
        path: 'src/a.ts',
        changeKind: 'edited',
        diff: ' one\n-two\n+TWO',
        additions: 1,
        deletions: 1,
      }],
      additions: 1,
      deletions: 1,
    })
  })

  it('keeps failed edit tool calls as tools instead of diff cards', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_failed', name: 'Edit',
            input: { file_path: 'src/a.ts', old_string: 'old', new_string: 'new' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_failed', isError: true, result: 'not unique' },
          updatedAt: 0,
        },
      ],
    })
    expect(projection.rows.some((row) => row.kind === 'file')).toBe(false)
    const fold = projection.rows.find((row) => row.kind === 'turn-fold')
    expect(fold?.kind === 'turn-fold' ? fold.rows : []).toMatchObject([{
      kind: 'tools',
      items: [{ name: 'Edit', status: 'failed' }],
    }])
  })

  it('prefers the structured file.changed diff and does not duplicate the edit tool', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_1', name: 'Edit',
            input: { file_path: 'src/a.ts', old_string: 'one', new_string: 'two' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_1', isError: false, result: 'updated' },
          updatedAt: 0,
        },
        {
          id: 'file:edit_1', ordinal: 3, turnId: 'trn_1', kind: 'file.changed',
          payload: {
            toolCallId: 'edit_1', path: 'src/a.ts', changeKind: 'edited',
            diff: '@@ -1 +1 @@\n-one\n+two', additions: 1, deletions: 1,
          },
          updatedAt: 0,
        },
      ],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'turn-diff'])
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toHaveLength(1)
    expect(rollup?.kind === 'turn-diff' ? rollup.files[0] : undefined).toMatchObject({
      id: 'file:edit_1',
      diff: '@@ -1 +1 @@\n-one\n+two',
    })
  })

  it('suppresses a path-only file.changed event when the edit tool carries the diff', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_oc', name: 'edit',
            input: { filePath: 'src/a.ts', oldString: 'old', newString: 'new' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_oc', isError: false, result: 'ok' },
          updatedAt: 0,
        },
        {
          id: 'file:oc_1', ordinal: 3, turnId: 'trn_1', kind: 'file.changed',
          payload: { path: 'src/a.ts' },
          updatedAt: 0,
        },
      ],
    })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      id: 'file:edit_oc',
      path: 'src/a.ts',
      additions: 1,
      deletions: 1,
    }])
  })

  it('preserves raw paths and adds display paths for workspace and outside files', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_abs', name: 'Edit',
            input: { file_path: `${root}/src/a.ts`, old_string: 'one', new_string: 'two' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_abs', isError: false, result: 'updated' },
          updatedAt: 0,
        },
        {
          id: 'file:outside', ordinal: 3, turnId: 'trn_1', kind: 'file.changed',
          payload: { path: '/tmp/notes.md', diff: '-a\n+b', additions: 1, deletions: 1 },
          updatedAt: 0,
        },
      ],
    }, { workspaceRoot: root })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([
      {
        path: `${root}/src/a.ts`,
        displayPath: 'src/a.ts',
        absolutePath: `${root}/src/a.ts`,
        additions: 1,
        deletions: 1,
      },
      {
        path: '/tmp/notes.md',
        displayPath: '…/tmp/notes.md',
        outsideWorkspace: true,
        absolutePath: '/tmp/notes.md',
        additions: 1,
        deletions: 1,
      },
    ])
  })

  it('formats rename both sides while keeping raw old and new paths', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [{
        id: 'file:rename', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: {
          path: `${root}/src/new.ts`,
          oldPath: `${root}/src/old.ts`,
          changeKind: 'renamed',
          diff: '-old\n+new',
          additions: 1,
          deletions: 1,
        },
        updatedAt: 0,
      }],
    }, { workspaceRoot: root })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      path: `${root}/src/new.ts`,
      oldPath: `${root}/src/old.ts`,
      displayPath: 'src/new.ts',
      displayOldPath: 'src/old.ts',
      absolutePath: `${root}/src/new.ts`,
      absoluteOldPath: `${root}/src/old.ts`,
    }])
  })

  it('keeps a shortened display fallback when no workspace root is known', () => {
    const raw = '/home/olive/.icode/worktrees/f0914a6e/repo/wt/shared/session/rows/ChatFileRow.tsx'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [{
        id: 'file:no-root', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: { path: raw, diff: '-a\n+b', additions: 1, deletions: 1 },
        updatedAt: 0,
      }],
    })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      path: raw,
      displayPath: '…/session/rows/ChatFileRow.tsx',
      absolutePath: raw,
    }])
    const file = rollup?.kind === 'turn-diff' ? rollup.files[0] : undefined
    expect(file?.outsideWorkspace).not.toBe(true)
  })

  it('shows home-relative display paths for outside files under the user home', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [{
        id: 'file:home', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: { path: '/home/olive/Desktop/notes.md', diff: '-a\n+b', additions: 1, deletions: 1 },
        updatedAt: 0,
      }],
    }, { workspaceRoot: root })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      path: '/home/olive/Desktop/notes.md',
      displayPath: '~/Desktop/notes.md',
      outsideWorkspace: true,
      absolutePath: '/home/olive/Desktop/notes.md',
    }])
  })

  it('formats path-like tool targets and leaves commands, URLs, and queries alone', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, state: 'streaming', endedAt: null }],
      items: [
        {
          id: 'tool:read', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'read_1', name: 'Read', input: { file_path: `${root}/shared/session/rows/ChatFileRow.tsx` } },
          updatedAt: 0,
        },
        {
          id: 'tool:bash', ordinal: 2, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'bash_1', name: 'Bash', input: { command: `cat ${root}/src/a.ts` } },
          updatedAt: 0,
        },
        {
          id: 'tool:web', ordinal: 3, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'web_1', name: 'WebFetch', input: { url: 'https://example.com/src/a.ts' } },
          updatedAt: 0,
        },
        {
          id: 'tool:grep', ordinal: 4, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'grep_1', name: 'Grep', input: { pattern: 'src/a.ts' } },
          updatedAt: 0,
        },
      ],
    }, { workspaceRoot: root })
    const tools = projection.rows.flatMap((row) => {
      if (row.kind === 'tools') return row.items
      if (row.kind === 'work') {
        return row.entries.flatMap((entry) => entry.kind === 'tool' ? [entry.tool] : [])
      }
      return []
    })
    expect(tools).toHaveLength(4)
    expect(tools[0]).toMatchObject({
      name: 'Read',
      title: `${root}/shared/session/rows/ChatFileRow.tsx`,
      path: `${root}/shared/session/rows/ChatFileRow.tsx`,
      displayPath: 'shared/session/rows/ChatFileRow.tsx',
      absolutePath: `${root}/shared/session/rows/ChatFileRow.tsx`,
    })
    expect(tools[1]).toMatchObject({ name: 'Bash', title: `cat ${root}/src/a.ts` })
    expect(tools[1]?.displayPath).toBeUndefined()
    expect(tools[2]).toMatchObject({ name: 'WebFetch', title: 'https://example.com/src/a.ts' })
    expect(tools[2]?.displayPath).toBeUndefined()
    expect(tools[3]).toMatchObject({ name: 'Grep', title: 'src/a.ts' })
    expect(tools[3]?.displayPath).toBeUndefined()
  })

  it('suppresses a path-only file.changed event across absolute and relative paths', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: {
            toolCallId: 'edit_oc', name: 'edit',
            input: { filePath: 'src/a.ts', oldString: 'old', newString: 'new' },
          },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_oc', isError: false, result: 'ok' },
          updatedAt: 0,
        },
        {
          id: 'file:oc_1', ordinal: 3, turnId: 'trn_1', kind: 'file.changed',
          payload: { path: `${root}/src/a.ts` },
          updatedAt: 0,
        },
      ],
    }, { workspaceRoot: root })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      id: 'file:edit_oc',
      path: 'src/a.ts',
    }])
  })

  it('expands a multi-file file.changed event into one row per file', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [{
        id: 'file:fc1', ordinal: 1, turnId: 'trn_1', kind: 'file.changed',
        payload: {
          toolCallId: 'fc1',
          changes: [
            { path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
            { path: 'src/b.ts', kind: { type: 'add' }, diff: 'hello\n' },
          ],
        },
        updatedAt: 0,
      }],
    })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([
      { id: 'file:fc1:0', path: 'src/a.ts', changeKind: 'edited', additions: 1, deletions: 1 },
      { id: 'file:fc1:1', path: 'src/b.ts', changeKind: 'added', additions: 1, deletions: 0 },
    ])
    expect(rollup).toMatchObject({ additions: 2, deletions: 1 })
  })

  it.each([
    ['OpenCode edit', 'edit', { filePath: 'src/oc.ts', oldString: 'a', newString: 'b' }],
    ['Pi edit', 'edit', { path: 'src/pi.ts', edits: [{ oldText: 'a', newText: 'b' }] }],
  ])('derives a diff row from %s tool input', (_label, name, input) => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:edit.started', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'edit_other', name, input },
          updatedAt: 0,
        },
        {
          id: 'tool:edit.completed', ordinal: 2, turnId: 'trn_1', kind: 'tool.completed',
          payload: { toolCallId: 'edit_other', isError: false, result: 'done' },
          updatedAt: 0,
        },
      ],
    })
    const rollup = projection.rows.find((row) => row.kind === 'turn-diff')
    expect(rollup?.kind === 'turn-diff' ? rollup.files : []).toMatchObject([{
      changeKind: 'edited',
      diff: '-a\n+b',
      additions: 1,
      deletions: 1,
    }])
  })

  it('groups consecutive thoughts and tools into collapsible work runs', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        { id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'First' }, updatedAt: 0 },
        { id: 'reasoning:r2', ordinal: 2, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Second' }, updatedAt: 0 },
        { id: 'tool:t1', ordinal: 3, turnId: 'trn_1', kind: 'tool.started', payload: { toolCallId: 't1', name: 'Read', path: 'README.md' }, status: 'completed', updatedAt: 0 },
        { id: 'message:m1', ordinal: 4, turnId: 'trn_1', kind: 'message.completed', payload: { text: 'Answer' }, updatedAt: 0 },
        { id: 'reasoning:r3', ordinal: 5, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Third' }, updatedAt: 0 },
        { id: 'reasoning:r4', ordinal: 6, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Fourth' }, updatedAt: 0 },
      ],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant'])
    const fold = projection.rows[1]
    const runs = fold?.kind === 'turn-fold' ? fold.rows : []
    expect(runs.map((row) => row.kind)).toEqual(['work', 'work'])
    expect(runs[0]?.kind === 'work' ? runs[0].entries.map((entry) => entry.kind) : [])
      .toEqual(['thought', 'thought', 'tool'])
    expect(runs[1]?.kind === 'work' ? runs[1].entries.map((entry) => entry.kind) : [])
      .toEqual(['thought', 'thought'])
  })

  it('keeps reasoning rows open while a turn is still running', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, state: 'streaming', endedAt: null }],
      items: [
        { id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Only', durationMs: 2500 }, updatedAt: 0 },
      ],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'turn-status', 'reasoning'])
    expect(projection.rows[2]).toMatchObject({ kind: 'reasoning', durationMs: 2500 })
  })

  it('carries reasoning durations into folded work runs', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        { id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'First', durationMs: 2500 }, updatedAt: 0 },
        { id: 'reasoning:r2', ordinal: 2, turnId: 'trn_1', kind: 'reasoning.completed', payload: { text: 'Second' }, updatedAt: 0 },
      ],
    })
    const fold = projection.rows[1]
    const run = fold?.kind === 'turn-fold' ? fold.rows[0] : undefined
    const first = run?.kind === 'work' ? run.entries[0] : undefined
    expect(first?.kind === 'thought' ? first.thought.durationMs : undefined).toBe(2500)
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
    const fold = projection.rows.find((row) => row.kind === 'turn-fold')
    const tools = fold?.kind === 'turn-fold'
      ? fold.rows.find((row) => row.kind === 'tools')
      : undefined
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
    expect(projection.liveLine).toMatchObject({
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
    expect(projection.liveLine).toMatchObject({ turnId: 'trn_1', label: 'working', reasoning: null })
  })
})


describe('subagent and background task projection', () => {
  it('places subagent groups and task rows outside the turn fold and hides duplicate Task tools', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'tool:read', ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'read_call', name: 'Read', input: { file_path: 'src/a.ts' } },
          updatedAt: 0,
        },
        {
          id: 'tool:task', ordinal: 2, turnId: 'trn_1', kind: 'tool.started',
          payload: { toolCallId: 'agent_call', name: 'Task', input: { description: 'Audit' } },
          updatedAt: 0,
        },
        {
          id: 'subagent:agent_call', ordinal: 3, turnId: 'trn_1', kind: 'subagent.updated',
          payload: {
            id: 'agent_call', groupId: 'trn_1', label: 'Audit', state: 'working',
            startedAt: 1_000, taskId: 'task_agent',
          },
          updatedAt: 0,
        },
        {
          id: 'subagent:agent_call_2', ordinal: 4, turnId: 'trn_1', kind: 'subagent.updated',
          payload: {
            id: 'agent_call_2', groupId: 'trn_1', label: 'Audit', state: 'completed',
            startedAt: 2_000, settledAt: 3_000,
          },
          updatedAt: 0,
        },
        {
          id: 'message:child', ordinal: 5, turnId: 'trn_1', kind: 'message.completed',
          agentId: 'agent_call', payload: { messageId: 'child', text: 'child output' },
          updatedAt: 0,
        },
        {
          id: 'background-task:task_shell', ordinal: 6, turnId: 'trn_1', kind: 'background_task.updated',
          payload: { id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev', state: 'working' },
          updatedAt: 0,
        },
        {
          id: 'background-task:task_agent', ordinal: 7, turnId: 'trn_1', kind: 'background_task.updated',
          payload: {
            id: 'task_agent', taskId: 'task_agent', kind: 'agent', label: 'Audit task',
            state: 'working', agentId: 'agent_call',
          },
          updatedAt: 0,
        },
        {
          id: 'background-task:ambient', ordinal: 8, turnId: 'trn_1', kind: 'background_task.updated',
          payload: { id: 'ambient', kind: 'monitor', label: 'ambient', state: 'working', ambient: true },
          updatedAt: 0,
        },
        {
          id: 'background-task:skip', ordinal: 9, turnId: 'trn_1', kind: 'background_task.updated',
          payload: { id: 'skip', kind: 'command', label: 'skip', state: 'working', skipTranscript: true },
          updatedAt: 0,
        },
        {
          id: 'message:m1', ordinal: 10, turnId: 'trn_1', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'Done' },
          updatedAt: 0,
        },
      ],
    })

    expect(projection.rows.map((row) => row.kind)).toEqual([
      'user', 'turn-fold', 'subagent-group', 'background-task', 'assistant',
    ])
    const fold = projection.rows[1]
    const foldedTools = fold?.kind === 'turn-fold' ? fold.rows : []
    expect(foldedTools).toHaveLength(1)
    expect(foldedTools[0]).toMatchObject({ kind: 'tools', items: [{ name: 'Read' }] })
    const group = projection.rows[2]
    expect(group).toMatchObject({
      kind: 'subagent-group',
      groupId: 'trn_1',
      agents: [
        { id: 'agent_call', label: 'Audit', state: 'working' },
        { id: 'agent_call_2', label: 'Audit 2', state: 'completed' },
      ],
    })
    const taskRow = projection.rows[3]
    expect(taskRow?.kind === 'background-task' ? taskRow.task.id : null).toBe('task_shell')
    expect(projection.rows.some((row) => row.kind === 'assistant' && row.text === 'child output')).toBe(false)
  })

  it('moves a durable row with no matching turn to the end instead of dropping it', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
      items: [
        {
          id: 'background-task:task_orphan', ordinal: 1, turnId: 'trn_missing',
          kind: 'background_task.updated',
          payload: { id: 'task_orphan', kind: 'command', label: 'orphan', state: 'done' },
          updatedAt: 0,
        },
      ],
    })
    expect(projection.rows.map((row) => row.kind)).toEqual(['user', 'background-task'])
  })

  it('projects a subagent transcript without folding its work runs', () => {
    const state = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready' as const,
      items: [{
        id: 'subagent:agent_1', ordinal: 2, turnId: 'trn_1', kind: 'subagent.updated',
        payload: {
          id: 'agent_1', groupId: 'trn_1', label: 'Audit', state: 'working',
          prompt: 'Inspect auth', startedAt: 1_000,
        },
        updatedAt: 0,
      }],
      subagentTranscripts: {
        agent_1: {
          loaded: true,
          loading: false,
          hasMore: false,
          error: null,
          items: [
            {
              id: 'reasoning:r1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed',
              agentId: 'agent_1', payload: { text: 'Think first', durationMs: 1_200 }, updatedAt: 0,
            },
            {
              id: 'tool:t1', ordinal: 2, turnId: 'trn_1', kind: 'tool.started', agentId: 'agent_1',
              payload: { toolCallId: 't1', name: 'Read', input: { file_path: 'auth.go' } }, updatedAt: 0,
            },
            {
              id: 'tool:t1', ordinal: 3, turnId: 'trn_1', kind: 'tool.completed', agentId: 'agent_1',
              payload: { toolCallId: 't1', result: 'ok' }, updatedAt: 0,
            },
            {
              id: 'message:m1', ordinal: 4, turnId: 'trn_1', kind: 'message.completed', agentId: 'agent_1',
              payload: { messageId: 'm1', text: 'Found it' }, updatedAt: 0,
            },
          ],
        },
      },
      subagentStreaming: { agent_1: 'Still checking' },
      subagentReasoning: { agent_1: 'A live thought' },
    }
    const projection = projectSubagentChat(state, 'agent_1')
    expect(projection.rows.map((row) => row.kind)).toEqual([
      'user', 'work', 'assistant', 'assistant',
    ])
    expect(projection.rows[0]).toMatchObject({ kind: 'user', text: 'Inspect auth' })
    expect(projection.rows[1]).toMatchObject({
      kind: 'work',
      entries: [
        { kind: 'thought', thought: { text: 'Think first', durationMs: 1_200 } },
        { kind: 'tool', tool: { name: 'Read', title: 'auth.go', output: 'ok' } },
      ],
    })
    expect(projection.rows[2]).toMatchObject({ kind: 'assistant', text: 'Found it' })
    expect(projection.rows[3]).toMatchObject({
      kind: 'assistant', text: 'Still checking', streaming: true,
    })
    expect(projection.liveLine).toEqual({
      turnId: 'subagent:agent_1',
      label: 'thinking',
      reasoning: { text: 'A live thought', key: 'subagent-reasoning:agent_1' },
    })
  })

  it('renders an empty settled subagent transcript and a working line without reasoning', () => {
    const working = projectSubagentChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      items: [{
        id: 'subagent:agent_2', ordinal: 1, turnId: 'trn_1', kind: 'subagent.updated',
        payload: { id: 'agent_2', groupId: 'trn_1', label: 'Audit', state: 'working' },
        updatedAt: 0,
      }],
    }, 'agent_2')
    expect(working.rows).toEqual([])
    expect(working.liveLine).toEqual({
      turnId: 'subagent:agent_2', label: 'working', reasoning: null,
    })

    const settled = projectSubagentChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      items: [{
        id: 'subagent:agent_3', ordinal: 1, turnId: 'trn_1', kind: 'subagent.updated',
        payload: { id: 'agent_3', groupId: 'trn_1', label: 'Audit', state: 'completed' },
        updatedAt: 0,
      }],
    }, 'agent_3')
    expect(settled).toEqual({ rows: [], liveLine: null })
  })
})

describe('message timestamps and actions', () => {
  it('marks only the last assistant response per turn and the newest response overall', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [
        {
          ...turn,
          turnId: 'trn_1',
          prompt: 'First',
          startedAt: '2026-01-01T00:00:00.000Z',
          endedAt: '2026-01-01T00:00:03.000Z',
        },
        {
          ...turn,
          turnId: 'trn_2',
          prompt: 'Second',
          startedAt: '2026-01-01T00:00:04.000Z',
          endedAt: '2026-01-01T00:00:07.000Z',
        },
      ],
      items: [
        {
          id: 'message:m1', ordinal: 1, turnId: 'trn_1', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'First answer' }, createdAt: 1_000, updatedAt: 1_000,
        },
        {
          id: 'message:m2', ordinal: 2, turnId: 'trn_1', kind: 'message.completed',
          payload: { messageId: 'm2', text: 'Final answer of first turn' },
          createdAt: 2_000, updatedAt: 2_000,
        },
        {
          id: 'message:m3', ordinal: 3, turnId: 'trn_2', kind: 'message.completed',
          payload: { messageId: 'm3', text: 'Second answer' }, createdAt: 3_000, updatedAt: 3_000,
        },
      ],
      requests: [],
    })
    const assistantRows = projection.rows.filter((row) => row.kind === 'assistant')
    expect(assistantRows).toHaveLength(3)
    expect(assistantRows[0]).not.toHaveProperty('actions')
    expect(assistantRows[1]).toMatchObject({
      text: 'Final answer of first turn',
      timestamp: 2_000,
      actions: { latest: false },
    })
    expect(assistantRows[2]).toMatchObject({
      text: 'Second answer',
      timestamp: 3_000,
      actions: { latest: true },
    })
    const userRows = projection.rows.filter((row) => row.kind === 'user')
    expect(userRows[0]?.kind === 'user' ? userRows[0].timestamp : null)
      .toBe(Date.parse('2026-01-01T00:00:00.000Z'))
    expect(userRows[1]?.kind === 'user' ? userRows[1].timestamp : null)
      .toBe(Date.parse('2026-01-01T00:00:04.000Z'))
  })

  it('hides controls while a turn is active and leaves the prior latest answer hover-only', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [
        { ...turn, turnId: 'trn_1' },
        {
          turnId: 'trn_2', state: 'streaming', prompt: 'Again',
          startedAt: '2026-01-01T00:00:05.000Z',
        },
      ],
      items: [
        {
          id: 'message:m1', ordinal: 1, turnId: 'trn_1', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'Earlier answer' }, createdAt: 1_000, updatedAt: 1_000,
        },
        {
          id: 'message:m2', ordinal: 2, turnId: 'trn_2', kind: 'message.completed',
          payload: { messageId: 'm2', text: 'Working answer' }, createdAt: 2_000, updatedAt: 2_000,
        },
      ],
      streaming: { trn_2: 'Streaming tail' },
      requests: [],
    })
    const earlier = projection.rows.find((row) => row.kind === 'assistant' && row.text === 'Earlier answer')
    expect(earlier).toMatchObject({ actions: { latest: false } })
    const active = projection.rows.filter((row) => row.kind === 'assistant' && row.text === 'Working answer')
    expect(active).toHaveLength(1)
    expect(active[0]).not.toHaveProperty('actions')
    const live = projection.rows.find((row) => row.kind === 'assistant' && row.streaming === true)
    expect(live).not.toHaveProperty('actions')
  })

  it('does not give pending user prompts timestamps or controls', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      pending: [{ id: 'p1', text: 'unsent', attachments: [] }],
    })
    expect(projection.rows).toEqual([
      expect.objectContaining({ kind: 'user', text: 'unsent', pending: true }),
    ])
    expect(projection.rows[0]).not.toHaveProperty('timestamp')
  })

  it('marks the last settled response in a subagent transcript', () => {
    const state = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready' as const,
      items: [{
        id: 'subagent:agent_1', ordinal: 1, turnId: 'trn_1', kind: 'subagent.updated',
        payload: {
          id: 'agent_1', groupId: 'trn_1', label: 'Audit', state: 'working',
          prompt: 'Inspect auth', startedAt: 4_000,
        },
        createdAt: 4_000, updatedAt: 4_000,
      }],
      subagentTranscripts: {
        agent_1: {
          loaded: true, loading: false, hasMore: false, error: null,
          items: [
            {
              id: 'message:cm1', ordinal: 2, turnId: 'trn_1', kind: 'message.completed',
              agentId: 'agent_1', payload: { messageId: 'cm1', text: 'First' },
              createdAt: 5_000, updatedAt: 5_000,
            },
            {
              id: 'message:cm2', ordinal: 3, turnId: 'trn_1', kind: 'message.completed',
              agentId: 'agent_1', payload: { messageId: 'cm2', text: 'Second' },
              createdAt: 6_000, updatedAt: 6_000,
            },
          ],
        },
      },
    }
    const working = projectSubagentChat(state, 'agent_1')
    expect(working.rows.map((row) => row.kind)).toEqual(['user', 'assistant', 'assistant'])
    expect(working.rows[0]).toMatchObject({ timestamp: 4_000 })
    expect(working.rows[1]).not.toHaveProperty('actions')
    expect(working.rows[2]).not.toHaveProperty('actions')

    const settled = projectSubagentChat({
      ...state,
      items: [{
        ...state.items[0]!,
        payload: { ...state.items[0]!.payload, state: 'completed' },
      }],
    }, 'agent_1')
    expect(settled.rows[1]).not.toHaveProperty('actions')
    expect(settled.rows[2]).toMatchObject({ timestamp: 6_000, actions: { latest: true } })
  })
})

describe('context compaction rows', () => {
  it('shows a compacting live line while compaction is active', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{
        turnId: 'trn_c', state: 'streaming', prompt: '/compact',
        startedAt: '2026-01-01T00:00:00.000Z',
      }],
      compacting: { trn_c: true },
    })
    expect(projection.liveLine).toMatchObject({ turnId: 'trn_c', label: 'compacting', reasoning: null })
  })

  it('renders a completed compaction notice with token counts', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, turnId: 'trn_1', state: 'completed' }],
      items: [{
        id: 'context.compacted:2', ordinal: 2, turnId: 'trn_1', kind: 'context.compacted',
        payload: { trigger: 'manual', preTokens: 180000, postTokens: 24000, durationMs: 4200 },
        createdAt: 2_000, updatedAt: 2_000,
      }],
    })
    expect(projection.rows.find((row) => row.kind === 'compaction')).toMatchObject({
      kind: 'compaction',
      trigger: 'manual',
      title: 'Context compacted',
      sizes: '180k → 24k tokens',
    })
  })

  it('labels automatic compaction and reports failures', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [{ ...turn, turnId: 'trn_1', state: 'completed' }],
      items: [
        {
          id: 'context.compacted:2', ordinal: 2, turnId: 'trn_1', kind: 'context.compacted',
          payload: { trigger: 'auto', preTokens: 120000, postTokens: 16000 },
          createdAt: 1_000, updatedAt: 1_000,
        },
        {
          id: 'context.compact_failed:3', ordinal: 3, turnId: 'trn_1', kind: 'context.compact_failed',
          payload: { error: 'boom' }, createdAt: 2_000, updatedAt: 2_000,
        },
      ],
    })
    expect(projection.rows.filter((row) => row.kind === 'compaction')).toEqual([
      expect.objectContaining({
        kind: 'compaction', trigger: 'auto',
        title: 'Context compacted automatically', sizes: '120k → 16k tokens',
      }),
    ])
    expect(projection.rows.filter((row) => row.kind === 'notice')).toEqual([
      expect.objectContaining({
        level: 'warning', title: 'Context compaction failed', message: 'boom',
      }),
    ])
  })
})

describe('worker report turns', () => {
  it('renders a worker report card instead of the wake prompt user bubble', () => {
    const workerPrompt = [
      '[Worker report]',
      'Worker: wrk_1 — Fix login',
      'Repo: host_2/iCode · branch icode/wt_1',
      'Worktree: /work/wt_1',
      'Status: completed',
      '',
      'Changed the redirect.',
    ].join('\n')
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [
        {
          turnId: 'trn_wake', state: 'completed', prompt: workerPrompt,
          origin: 'worker', originRef: 'wrk_1',
          startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:05.000Z',
        },
      ],
      items: [
        {
          ordinal: 1, turnId: 'trn_wake', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'On it — the redirect is fixed.' },
          createdAt: '2026-01-01T00:00:02.000Z', updatedAt: '2026-01-01T00:00:02.000Z',
        },
      ],
    })
    expect(projection.rows[0]).toMatchObject({
      kind: 'worker-report',
      workerId: 'wrk_1',
      title: 'Fix login',
      repo: 'host_2/iCode',
      branch: 'icode/wt_1',
      status: 'completed',
      report: 'Changed the redirect.',
    })
    expect(projection.rows.some((row) => row.kind === 'user')).toBe(false)
    // The Bot's own reply still renders as an assistant message.
    expect(projection.rows[1]).toMatchObject({
      kind: 'assistant',
      text: 'On it — the redirect is fixed.',
    })
  })

  it('keeps ordinary prompts as user rows', () => {
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [turn],
    })
    expect(projection.rows[0]).toMatchObject({ kind: 'user', text: 'Fix the shipping rule' })
  })
  it('projects one turn through the same shared row rules without its wake prompt', () => {
    const second: ChatTurn = {
      turnId: 'trn_2', state: 'completed', prompt: 'Second prompt',
      startedAt: '2026-01-01T00:01:00.000Z', endedAt: '2026-01-01T00:01:03.000Z',
    }
    const state = {
      ...EMPTY_CHAT_STATE,
      phase: 'ready' as const,
      turns: [turn, second],
      items: [
        {
          id: 'reasoning:trn_1:1', ordinal: 1, turnId: 'trn_1', kind: 'reasoning.completed',
          payload: { text: 'thinking about it', durationMs: 900 },
          createdAt: 1, updatedAt: 1,
        },
        {
          id: 'message:m_1', ordinal: 2, turnId: 'trn_1', kind: 'message.completed',
          payload: { messageId: 'm_1', text: 'First answer' },
          createdAt: 2, updatedAt: 2,
        },
        {
          id: 'message:m_2', ordinal: 3, turnId: 'trn_2', kind: 'message.completed',
          payload: { messageId: 'm_2', text: 'Second answer' },
          createdAt: 3, updatedAt: 3,
        },
      ],
    }
    const full = projectChat(state)
    const secondStart = full.rows.findIndex((row) => row.id === 'user:trn_2')
    expect(secondStart).toBeGreaterThan(0)
    const firstTurnRows = full.rows.slice(0, secondStart)
    // Same rows in the same order with the prompt kept. Only the "latest
    // response" action flag differs after scoping (the turn is the only one).
    const normalizeActions = (rows: typeof firstTurnRows) => rows.map((row) => (
      row.kind === 'assistant' && row.actions !== undefined
        ? { ...row, actions: { latest: false } }
        : row
    ))
    expect(normalizeActions(projectChatTurn(state, 'trn_1')?.rows ?? [])).toEqual(normalizeActions(firstTurnRows))
    const scoped = projectChatTurn(state, 'trn_1', { omitPrompt: true })
    expect(scoped).not.toBeNull()
    expect(scoped!.rows.map((row) => row.id)).toEqual(firstTurnRows.slice(1).map((row) => row.id))
    expect(scoped!.rows.some((row) => row.kind === 'user')).toBe(false)
    expect(scoped!.rows.find((row) => row.kind === 'turn-fold')).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({ kind: 'reasoning', text: 'thinking about it' }),
      ]),
    })
    expect(scoped!.rows.some((row) => row.kind === 'assistant' && row.text === 'Second answer')).toBe(false)
    expect(scopedChatStateForTurn(state, 'missing')).toBeNull()
    expect(projectChatTurn(state, 'missing')).toBeNull()
  })
  it('renders worker request wakes privately and shows worker event receipts', () => {
    const requestWake = {
      turnId: 'trn_req', state: 'completed', prompt: 'private request wake',
      origin: 'worker_request', originRef: 'wrk_1',
      startedAt: '2026-01-01T00:00:02.000Z', endedAt: '2026-01-01T00:00:03.000Z',
    }
    const receipt = {
      turnId: 'trn_evt', state: 'completed',
      prompt: JSON.stringify({
        kind: 'question_answered', workerId: 'wrk_1', workerTitle: 'Fix login',
        question: 'Both paths?', answer: 'both paths', actor: 'bot', source: 'task',
      }),
      origin: 'worker_event', originRef: 'wrk_1',
      startedAt: '2026-01-01T00:00:04.000Z', endedAt: '2026-01-01T00:00:04.000Z',
    }
    const projection = projectChat({
      ...EMPTY_CHAT_STATE,
      phase: 'ready',
      turns: [requestWake, receipt],
      items: [{
        ordinal: 1, turnId: 'trn_req', kind: 'message.completed',
        payload: { messageId: 'm_hidden', text: 'hidden reply' },
        createdAt: '2026-01-01T00:00:02.000Z', updatedAt: '2026-01-01T00:00:02.000Z',
      }],
    })
    expect(projection.rows).toHaveLength(1)
    expect(projection.rows[0]).toMatchObject({
      kind: 'receipt',
      title: 'Worker question · Fix login',
      answer: 'Both paths? Nova answered from your task: both paths',
      by: 'Nova',
      tone: 'success',
    })
  })

})
