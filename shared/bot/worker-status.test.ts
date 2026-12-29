import { describe, expect, it } from 'vitest'
import type { BotWorker } from '@shared/client/types/worker'
import {
  canCleanUpWorker,
  formatWorkerDuration,
  groupBotWorkers,
  isCleanedWorker,
  workerBranchLabel,
  workerElapsedMs,
  workerHasSession,
} from './worker-status'

function worker(overrides: Partial<BotWorker> & Pick<BotWorker, 'id'>): BotWorker {
  return {
    botHostId: 'host_1', botId: 'bot_1', botChatId: 'chat_1',
    hostId: 'host_2', hostName: 'Host', hostOnline: true,
    repoId: 'repo_1', repoName: 'iCode', title: overrides.id,
    prompt: 'Do work', status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:01:00.000Z',
    ...overrides,
  }
}

describe('worker-status helpers', () => {
  it('groups workers into needs-you, working, and finished sections', () => {
    const grouped = groupBotWorkers([
      worker({ id: 'w1', status: 'waiting' }),
      worker({ id: 'w2', status: 'starting' }),
      worker({ id: 'w3', status: 'running' }),
      worker({ id: 'w4', status: 'completed' }),
      worker({ id: 'w5', status: 'failed' }),
    ])
    expect(grouped.needsYou.map((entry) => entry.id)).toEqual(['w1'])
    expect(grouped.working.map((entry) => entry.id)).toEqual(['w2', 'w3'])
    expect(grouped.finished.map((entry) => entry.id)).toEqual(['w4', 'w5'])
  })

  it('computes elapsed time and formats durations', () => {
    const running = worker({ id: 'a', status: 'running', createdAt: '2026-01-01T00:00:00.000Z' })
    expect(workerElapsedMs(running, Date.parse('2026-01-01T00:02:14.000Z'))).toBe(134_000)
    expect(formatWorkerDuration(134_000)).toBe('2m 14s')
    expect(formatWorkerDuration(512_000)).toBe('8m 32s')
  })

  it('labels new branches and reused worktrees', () => {
    expect(workerBranchLabel(worker({ id: 'new', branch: 'icode/fix-login', placement: 'new' }))).toBe('icode/fix-login')
    expect(workerBranchLabel(worker({ id: 'reused', branch: 'icode/fix-login', placement: 'existing' })))
      .toBe('in worktree icode/fix-login')
    expect(workerBranchLabel(worker({ id: 'none' }))).toBe('')
  })

  it('opens and cleans up settled workers, but not cleaned or active ones', () => {
    const settled = worker({ id: 'settled', status: 'completed', worktreeId: 'wt_1', sessionId: 'ses_1' })
    expect(workerHasSession(settled)).toBe(true)
    expect(canCleanUpWorker(settled)).toBe(true)

    const cleaned = worker({
      id: 'cleaned', status: 'completed', worktreeId: 'wt_1', sessionId: 'ses_1',
      cleanedAt: '2026-01-01T00:05:00.000Z',
    })
    expect(isCleanedWorker(cleaned)).toBe(true)
    expect(workerHasSession(cleaned)).toBe(false)
    expect(canCleanUpWorker(cleaned)).toBe(false)

    const waiting = worker({ id: 'waiting', status: 'waiting', worktreeId: 'wt_1', sessionId: 'ses_1' })
    expect(canCleanUpWorker(waiting)).toBe(false)
    const starting = worker({ id: 'starting', status: 'starting', worktreeId: 'wt_1', sessionId: 'ses_1' })
    expect(canCleanUpWorker(starting)).toBe(false)

    const noWorktree = worker({ id: 'nowt', status: 'stopped', sessionId: 'ses_1' })
    expect(canCleanUpWorker(noWorktree)).toBe(false)
  })
})
