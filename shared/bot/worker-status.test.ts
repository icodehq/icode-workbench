import { describe, expect, it } from 'vitest'
import type { BotWorker } from '@shared/client/types/worker'
import {
  formatWorkerDuration,
  groupBotWorkers,
  workerElapsedMs,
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
})
