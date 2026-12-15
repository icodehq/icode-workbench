import { describe, expect, it } from 'vitest'

import type { ChatRow } from '@shared/chat/projection'

import { chatRowsEqual } from './ChatRowView'

describe('chatRowsEqual', () => {
  it('treats rebuilt rows with identical data as equal', () => {
    const left: ChatRow = {
      kind: 'assistant',
      id: 'msg_1',
      text: 'Hello',
      timestamp: 1,
      actions: { latest: true },
    }
    const right: ChatRow = {
      kind: 'assistant',
      id: 'msg_1',
      text: 'Hello',
      timestamp: 1,
      actions: { latest: true },
    }
    expect(chatRowsEqual(left, right)).toBe(true)
  })

  it('detects streamed text and nested tool changes', () => {
    const base: ChatRow = {
      kind: 'tools',
      id: 'tools:trn_1:a',
      items: [{ id: 'a', name: 'Read', title: 'file', status: 'running', output: '', diff: '', path: 'a.ts' }],
    }
    const finished: ChatRow = {
      kind: 'tools',
      id: 'tools:trn_1:a',
      items: [{ id: 'a', name: 'Read', title: 'file', status: 'completed', output: '', diff: '', path: 'a.ts' }],
    }
    expect(chatRowsEqual(base, base)).toBe(true)
    expect(chatRowsEqual(base, finished)).toBe(false)
    expect(chatRowsEqual(
      { kind: 'assistant', id: 's', text: 'one' },
      { kind: 'assistant', id: 's', text: 'one two' },
    )).toBe(false)
  })
})
