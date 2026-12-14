import { describe, expect, it } from 'vitest'
import {
  emptySidebarOrder,
  loadSidebarOrder,
  moveId,
  moveSidebarOrder,
  orderIds,
  saveSidebarOrder,
  scopedOrder,
  SIDEBAR_ORDER_KEY,
  withScopedOrder,
} from './sidebar-order'

function memoryStorage(initial?: string, extra?: Record<string, string>): Storage {
  const values = new Map<string, string>()
  if (initial !== undefined) values.set(SIDEBAR_ORDER_KEY, initial)
  for (const [key, value] of Object.entries(extra ?? {})) values.set(key, value)
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key) },
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

describe('sidebar order', () => {
  it('keeps stored ids first and appends new ids in natural order', () => {
    expect(orderIds(['a', 'b', 'c'], ['c', 'a'])).toEqual(['c', 'a', 'b'])
    expect(orderIds(['a', 'b'], [])).toEqual(['a', 'b'])
    expect(orderIds(['a', 'b'], ['gone', 'b'])).toEqual(['b', 'a'])
    expect(orderIds(['a', 'b', 'c'], ['b', 'b'])).toEqual(['b', 'a', 'c'])
  })

  it('moves one id before or after another', () => {
    expect(moveId(['a', 'b', 'c'], 'a', 'c', true)).toEqual(['b', 'c', 'a'])
    expect(moveId(['a', 'b', 'c'], 'c', 'a', false)).toEqual(['c', 'a', 'b'])
    expect(moveId(['a', 'b', 'c'], 'a', 'a', true)).toEqual(['a', 'b', 'c'])
    expect(moveId(['a', 'b'], 'missing', 'a', false)).toEqual(['a', 'b'])
    expect(moveId(['a', 'b'], 'a', 'missing', false)).toEqual(['a', 'b'])
  })

  it('reads and writes dense orders per scope', () => {
    const order = withScopedOrder(emptySidebarOrder(), { kind: 'sessions', worktreeId: 'wt_1' }, ['s2', 's1'])
    expect(scopedOrder(order, { kind: 'sessions', worktreeId: 'wt_1' })).toEqual(['s2', 's1'])
    expect(scopedOrder(order, { kind: 'sessions', worktreeId: 'wt_2' })).toEqual([])

    const moved = moveSidebarOrder(
      order,
      { kind: 'sessions', worktreeId: 'wt_1' },
      ['s1', 's2', 's3'],
      's3',
      's2',
      false,
    )
    expect(scopedOrder(moved, { kind: 'sessions', worktreeId: 'wt_1' })).toEqual(['s3', 's2', 's1'])
  })

  it('round-trips through storage and tolerates malformed data', () => {
    const store = memoryStorage()
    expect(loadSidebarOrder(store)).toEqual(emptySidebarOrder())

    const order = {
      hosts: ['h2', 'h1'],
      projects: { h1: ['r1'] },
      worktrees: { r1: ['w2', 'w1'] },
      sessions: { w1: ['s2'] },
    }
    saveSidebarOrder(order, store)
    expect(loadSidebarOrder(store)).toEqual(order)

    expect(loadSidebarOrder(memoryStorage('{'))).toEqual(emptySidebarOrder())
    expect(loadSidebarOrder(memoryStorage(JSON.stringify({
      hosts: 'nope',
      projects: { h1: ['ok', 3, ''] },
      worktrees: ['bad'],
      sessions: null,
    })))).toEqual({
      hosts: [],
      projects: { h1: ['ok'] },
      worktrees: {},
      sessions: {},
    })
  })
})
