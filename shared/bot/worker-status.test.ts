import { describe, expect, it } from 'vitest'
import type { BotWorker } from '@shared/client/types/worker'
import {
  activeWorkersForChat,
  botChatTabTone,
  formatWorkerDuration,
  groupBotWorkers,
  waitingWorkersForChat,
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

  it('filters active and waiting workers by origin chat', () => {
    const workers = [
      worker({ id: 'a', botChatId: 'chat_a', status: 'running' }),
      worker({ id: 'b', botChatId: 'chat_a', status: 'waiting' }),
      worker({ id: 'c', botChatId: 'chat_a', status: 'completed' }),
      worker({ id: 'd', botChatId: 'chat_b', status: 'waiting' }),
    ]
    expect(activeWorkersForChat(workers, 'chat_a').map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(waitingWorkersForChat(workers, 'chat_a').map((entry) => entry.id)).toEqual(['b'])
    expect(activeWorkersForChat(workers, null)).toEqual([])
  })

  it('computes elapsed time and worker-aware tab tones', () => {
    const running = worker({ id: 'a', status: 'running', createdAt: '2026-01-01T00:00:00.000Z' })
    const waiting = worker({ id: 'b', status: 'waiting' })
    expect(workerElapsedMs(running, Date.parse('2026-01-01T00:02:14.000Z'))).toBe(134_000)
    expect(formatWorkerDuration(134_000)).toBe('2m 14s')
    expect(formatWorkerDuration(512_000)).toBe('8m 32s')
    expect(botChatTabTone('live', [waiting])).toBe('warning')
    expect(botChatTabTone('live', [running])).toBe('processing')
    expect(botChatTabTone('live', [])).toBe('success')
  })
})
