import { describe, expect, it } from 'vitest'

import type { ChatBackgroundTask, ChatSubagent } from '@shared/client/types/chat'

import {
  backgroundTaskElapsedMs,
  backgroundTaskStateKey,
  collectChatWork,
  disambiguateSubagentLabels,
  formatBackgroundTaskStatus,
  formatCompactTokens,
  groupElapsedMs,
  isTaskActive,
  stopTaskKey,
  subagentElapsedMs,
  subagentRoleLabel,
  subagentStateKey,
  summarizeSubagentGroup,
} from './subagents'

function agent(overrides: Partial<ChatSubagent> & { id: string }): ChatSubagent {
  return {
    groupId: 'grp',
    label: 'Audit',
    state: 'working',
    ...overrides,
  }
}

function task(overrides: Partial<ChatBackgroundTask> & { id: string }): ChatBackgroundTask {
  return {
    kind: 'command',
    label: 'pnpm dev',
    state: 'working',
    ...overrides,
  }
}

describe('subagent helpers', () => {
  it('disambiguates duplicate labels with ordinals', () => {
    const labels = disambiguateSubagentLabels([
      agent({ id: 'a' }),
      agent({ id: 'b' }),
      agent({ id: 'c', label: 'Audit 2' }),
    ]).map((entry) => entry.label)
    expect(labels).toEqual(['Audit', 'Audit 3', 'Audit 2'])
    expect(disambiguateSubagentLabels([
      agent({ id: 'a', label: 'One' }),
      agent({ id: 'b', label: 'Two' }),
    ]).map((entry) => entry.label)).toEqual(['One', 'Two'])
  })

  it('summarizes working, mixed, and settled groups with overlap-aware clocks', () => {
    const active = summarizeSubagentGroup([
      agent({ id: 'a', startedAt: 1_000, totalTokens: 120 }),
      agent({ id: 'b', startedAt: 2_000, totalTokens: 80 }),
    ])
    expect(active).toMatchObject({
      total: 2, working: 2, settledState: null, adverseState: null, tokens: 200, clockStartedAt: 1_000, settledAt: null,
    })
    expect(groupElapsedMs(active, 5_500)).toBe(4_500)

    const mixed = summarizeSubagentGroup([
      agent({ id: 'a', state: 'working', startedAt: 1_000 }),
      agent({ id: 'b', state: 'completed', startedAt: 2_000, settledAt: 4_000 }),
    ])
    expect(mixed.working).toBe(1)
    expect(groupElapsedMs(mixed, 5_000)).toBe(4_000)

    const settled = summarizeSubagentGroup([
      agent({ id: 'a', state: 'failed', startedAt: 1_000, settledAt: 2_000 }),
      agent({ id: 'b', state: 'completed', startedAt: 1_500, settledAt: 3_000 }),
    ])
    expect(settled).toMatchObject({
      working: 0, settledState: 'failed', settledCount: 1, adverseState: 'failed', adverseCount: 1,
      clockStartedAt: 1_000, settledAt: 3_000,
    })
    expect(groupElapsedMs(settled, 99_000)).toBe(2_000)
  })

  it('formats tokens, roles, state keys, elapsed times, and task status', () => {
    expect(formatCompactTokens(999)).toBe('999')
    expect(formatCompactTokens(1_000)).toBe('1k')
    expect(formatCompactTokens(1_500)).toBe('1.5k')
    expect(formatCompactTokens(1_000_000)).toBe('1M')
    expect(subagentRoleLabel('code-reviewer')).toBe('Code reviewer')
    expect(subagentRoleLabel('default')).toBeNull()
    expect(backgroundTaskStateKey('blocked')).toBe('Failed')
    expect(subagentStateKey('completed')).toBe('Completed')
    expect(subagentElapsedMs(agent({ id: 'a', state: 'working', startedAt: 1_000 }), 3_400)).toBe(2_400)
    expect(subagentElapsedMs(agent({ id: 'a', state: 'completed', startedAt: 1_000, settledAt: 2_500 }), 9_000)).toBe(1_500)
    const shell = task({ id: 't1', taskId: 'live_task', state: 'working', startedAt: 1_000 })
    expect(isTaskActive(shell)).toBe(true)
    expect(backgroundTaskElapsedMs(shell, 4_000)).toBe(3_000)
    expect(stopTaskKey(shell)).toBe('live_task')
    expect(formatBackgroundTaskStatus(shell)).toBe('Working')
    expect(formatBackgroundTaskStatus(
      task({ id: 't2', state: 'blocked', error: 'exit 1', totalTokens: 1_200 }),
      (key, vars) => key.replace('{count}', String(vars?.count ?? '')),
    )).toBe('Failed · exit 1 · 1.2k tokens')
    expect(backgroundTaskElapsedMs(task({ id: 't3', state: 'done', durationMs: 700 }), 5_000)).toBe(700)
  })

  it('collects the latest non-ambient work snapshots in item order', () => {
    const collected = collectChatWork([
      {
        kind: 'subagent.updated',
        payload: { id: 'agent_1', groupId: 'trn_1', label: 'Audit', state: 'working' },
      },
      {
        kind: 'background_task.updated',
        payload: { id: 'task_1', taskId: 'task_1', kind: 'command', label: 'dev', state: 'working' },
      },
      {
        kind: 'background_task.updated',
        payload: { id: 'task_ambient', taskId: 'task_ambient', kind: 'monitor', label: 'm', state: 'working', ambient: true },
      },
      {
        kind: 'subagent.updated',
        payload: { id: 'agent_1', groupId: 'trn_1', label: 'Audit', state: 'completed' },
      },
    ])
    expect(collected.subagents).toEqual([
      expect.objectContaining({ id: 'agent_1', state: 'completed' }),
    ])
    expect(collected.tasks).toEqual([
      expect.objectContaining({ id: 'task_1', state: 'working' }),
    ])
  })

  it('collapses background task records that share a CLI task id', () => {
    const collected = collectChatWork([
      {
        kind: 'background_task.updated',
        payload: {
          id: 'task_1', taskId: 'task_1', kind: 'command', label: 'dev', state: 'working',
        },
      },
      {
        kind: 'background_task.updated',
        payload: {
          id: 'task_1:2', taskId: 'task_1', kind: 'command', label: 'dev', state: 'done',
        },
      },
    ])
    expect(collected.tasks).toEqual([
      expect.objectContaining({ id: 'task_1:2', taskId: 'task_1', state: 'done' }),
    ])
  })
})
