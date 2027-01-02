import { describe, expect, it, vi } from 'vitest'

import type { BotGroupFrozenTurn } from '@shared/client/types/group'

import { GroupTurnRowsCache, type GroupTurnRowsState } from './group-turn-rows-cache'

function frozen(label: string): BotGroupFrozenTurn {
  return {
    turn: {
      turnId: label,
      state: 'completed',
      prompt: '',
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T10:00:05.000Z',
    },
    items: [],
    truncated: false,
  }
}

interface PendingLoad {
  turnId: string
  signal: AbortSignal
  resolve: (value: BotGroupFrozenTurn | null) => void
  reject: (cause: unknown) => void
}

function deferredLoader() {
  const pending: PendingLoad[] = []
  const load = vi.fn((_groupId: string, turnId: string, signal: AbortSignal) => (
    new Promise<BotGroupFrozenTurn | null>((resolve, reject) => {
      pending.push({ turnId, signal, resolve, reject })
    })
  ))
  return { load, pending }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('GroupTurnRowsCache', () => {
  it('caps concurrent loads and continues queued turns after an aborted request settles', async () => {
    const { load, pending } = deferredLoader()
    const cache = new GroupTurnRowsCache({ maxConcurrent: 2, load })
    const states = new Map<string, GroupTurnRowsState[]>()
    const listener = (turnId: string) => (state: GroupTurnRowsState) => {
      const list = states.get(turnId) ?? []
      list.push(state)
      states.set(turnId, list)
    }

    const releaseA = cache.acquire('grp_1', 'turn_a', listener('turn_a'))
    cache.acquire('grp_1', 'turn_b', listener('turn_b'))
    cache.acquire('grp_1', 'turn_c', listener('turn_c'))
    expect(pending.map((entry) => entry.turnId)).toEqual(['turn_a', 'turn_b'])

    // Releasing the only subscriber cancels A; once the abort settles the free
    // slot must start C instead of stranding it in loading.
    releaseA()
    expect(pending[0]!.signal.aborted).toBe(true)
    pending[0]!.reject(new DOMException('Aborted', 'AbortError'))
    await flush()
    expect(pending.map((entry) => entry.turnId)).toEqual(['turn_a', 'turn_b', 'turn_c'])

    pending[2]!.resolve(frozen('turn_c'))
    await flush()
    expect(states.get('turn_c')?.at(-1)?.status).toBe('ready')
    expect(states.get('turn_c')?.at(-1)?.frozen).toEqual(frozen('turn_c'))
  })

  it('shares one request per turn and reuses ready rows across subscribers', async () => {
    const { load, pending } = deferredLoader()
    const cache = new GroupTurnRowsCache({ load })
    const first = vi.fn()
    const second = vi.fn()
    const releaseFirst = cache.acquire('grp_1', 'turn_a', first)
    const releaseSecond = cache.acquire('grp_1', 'turn_a', second)
    expect(load).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenLastCalledWith({ status: 'loading', frozen: null })

    pending[0]!.resolve(frozen('turn_a'))
    await flush()
    expect(first).toHaveBeenLastCalledWith({ status: 'ready', frozen: frozen('turn_a') })
    expect(second).toHaveBeenLastCalledWith({ status: 'ready', frozen: frozen('turn_a') })
    releaseFirst()
    releaseSecond()

    const late = vi.fn()
    cache.acquire('grp_1', 'turn_a', late)
    expect(load).toHaveBeenCalledTimes(1)
    expect(late).toHaveBeenLastCalledWith({ status: 'ready', frozen: frozen('turn_a') })
  })

  it('evicts the least recently used idle entry beyond maxEntries', async () => {
    const { load, pending } = deferredLoader()
    const cache = new GroupTurnRowsCache({ maxEntries: 2, load })
    for (const turnId of ['turn_a', 'turn_b', 'turn_c']) {
      const release = cache.acquire('grp_1', turnId, () => {})
      pending.find((entry) => entry.turnId === turnId)?.resolve(frozen(turnId))
      await flush()
      release()
    }
    expect(cache.peek('grp_1', 'turn_a').status).toBe('idle')
    expect(cache.peek('grp_1', 'turn_b').status).toBe('ready')
    expect(cache.peek('grp_1', 'turn_c').status).toBe('ready')
  })

  it('reports load failures and retries after an error', async () => {
    const { load, pending } = deferredLoader()
    const cache = new GroupTurnRowsCache({ load })
    const states: GroupTurnRowsState[] = []
    const release = cache.acquire('grp_1', 'turn_a', (state) => { states.push(state) })
    pending[0]!.reject(new Error('rows unavailable'))
    await flush()
    expect(states.at(-1)).toEqual({ status: 'error', frozen: null, error: 'rows unavailable' })
    release()

    const retryStates: GroupTurnRowsState[] = []
    cache.acquire('grp_1', 'turn_a', (state) => { retryStates.push(state) })
    expect(load).toHaveBeenCalledTimes(2)
    pending[1]!.resolve(null)
    await flush()
    expect(retryStates.at(-1)).toEqual({ status: 'ready', frozen: null })
  })
})
