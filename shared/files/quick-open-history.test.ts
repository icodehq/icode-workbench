import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  readQuickOpenHistory,
  recordQuickOpenHistory,
  resetQuickOpenHistoryCache,
} from './quick-open-history'

beforeEach(() => {
  localStorage.clear()
  resetQuickOpenHistoryCache()
  vi.restoreAllMocks()
})

describe('quick open history', () => {
  it('keeps history per host and worktree', () => {
    recordQuickOpenHistory('host-a', 'wt-1', 'src/a.ts')
    recordQuickOpenHistory('host-a', 'wt-2', 'src/b.ts')
    recordQuickOpenHistory('host-b', 'wt-1', 'src/c.ts')

    expect(readQuickOpenHistory('host-a', 'wt-1')).toEqual(['src/a.ts'])
    expect(readQuickOpenHistory('host-a', 'wt-2')).toEqual(['src/b.ts'])
    expect(readQuickOpenHistory('host-b', 'wt-1')).toEqual(['src/c.ts'])
  })

  it('dedupes, moves a repeated path to the front, and caps the list', () => {
    recordQuickOpenHistory('host', 'wt', 'src/a.ts')
    recordQuickOpenHistory('host', 'wt', 'src/b.ts')
    recordQuickOpenHistory('host', 'wt', 'src/a.ts')
    expect(readQuickOpenHistory('host', 'wt')).toEqual(['src/a.ts', 'src/b.ts'])

    for (let index = 0; index < 120; index += 1) {
      recordQuickOpenHistory('host', 'wt', `src/file-${String(index)}.ts`)
    }
    const history = readQuickOpenHistory('host', 'wt')
    expect(history).toHaveLength(100)
    expect(history[0]).toBe('src/file-119.ts')
  })

  it('persists across cache resets', () => {
    recordQuickOpenHistory('host', 'wt', 'src/a.ts')
    resetQuickOpenHistoryCache()
    expect(readQuickOpenHistory('host', 'wt')).toEqual(['src/a.ts'])
  })

  it('does not throw when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    resetQuickOpenHistoryCache()
    expect(readQuickOpenHistory('host', 'wt')).toEqual([])
    expect(() => recordQuickOpenHistory('host', 'wt', 'src/a.ts')).not.toThrow()
    expect(readQuickOpenHistory('host', 'wt')).toEqual(['src/a.ts'])
  })
})
