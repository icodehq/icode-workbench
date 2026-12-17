import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitStatus } from '@shared/client/types/git'
import {
  resetWorktreeStatusStore,
  WorktreeStatusStore,
} from '@shared/workbench/worktree-status-store'

const identity = { hostId: 'hst_1', worktreeId: 'wt_1' }
const status = (overrides: Partial<GitStatus> = {}): GitStatus => ({
  branch: 'main',
  headOid: 'abc',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  clean: true,
  statusLength: 0,
  revision: 'rev-1',
  ...overrides,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function waitFor(check: () => boolean, timeout = 500): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

afterEach(() => {
  resetWorktreeStatusStore()
})

describe('WorktreeStatusStore', () => {
  it('deduplicates concurrent status reads', async () => {
    const pending = deferred<GitStatus>()
    const fetchStatus = vi.fn(() => pending.promise)
    const store = new WorktreeStatusStore({ fetchStatus })
    const first = store.ensure(identity)
    const second = store.ensure(identity, { includeStats: false })
    expect(fetchStatus).toHaveBeenCalledTimes(1)
    expect(fetchStatus.mock.calls[0]?.[2]).toBe(false)
    pending.resolve(status())
    await expect(first).resolves.toMatchObject({ branch: 'main' })
    await expect(second).resolves.toMatchObject({ branch: 'main' })
    expect(store.getSnapshot(identity).status?.branch).toBe('main')
  })

  it('upgrades to stats once and reuses the cached higher-fidelity result', async () => {
    const fetchStatus = vi.fn(async (
      _hostId: string, _worktreeId: string, includeStats: boolean,
    ) => status({ branch: includeStats ? 'stats' : 'base' }))
    const store = new WorktreeStatusStore({ fetchStatus })
    await store.ensure(identity)
    expect(store.getSnapshot(identity).hasStats).toBe(false)
    await store.ensure(identity, { includeStats: true })
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(fetchStatus.mock.calls[1]?.[2]).toBe(true)
    await store.ensure(identity)
    await store.ensure(identity, { includeStats: true })
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot(identity).hasStats).toBe(true)
  })

  it('coalesces watch invalidations into one refresh for subscribers', async () => {
    const fetchStatus = vi.fn(async () => status())
    const store = new WorktreeStatusStore({
      fetchStatus, debounceMs: 10, minIntervalMs: 0,
    })
    const listener = vi.fn()
    await store.ensure(identity)
    expect(fetchStatus).toHaveBeenCalledTimes(1)
    store.invalidate(identity)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fetchStatus).toHaveBeenCalledTimes(1)

    const unsubscribe = store.subscribe(identity, listener, { includeStats: true })
    store.invalidate(identity)
    store.invalidate(identity)
    store.invalidate(identity)
    await waitFor(() => fetchStatus.mock.calls.length >= 2)
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(fetchStatus.mock.calls[1]?.[2]).toBe(true)
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })

  it('runs one follow-up refresh when invalidation lands during a request', async () => {
    const first = deferred<GitStatus>()
    let calls = 0
    const fetchStatus = vi.fn(() => {
      calls += 1
      return calls === 1 ? first.promise : Promise.resolve(status({ branch: 'second' }))
    })
    const store = new WorktreeStatusStore({
      fetchStatus, debounceMs: 5, minIntervalMs: 0,
    })
    const unsubscribe = store.subscribe(identity, () => undefined)
    const request = store.ensure(identity)
    store.invalidate(identity)
    first.resolve(status({ branch: 'first' }))
    await request
    await waitFor(() => fetchStatus.mock.calls.length === 2)
    await waitFor(() => store.getSnapshot(identity).status?.branch === 'second')
    expect(store.getSnapshot(identity).status?.branch).toBe('second')
    unsubscribe()
  })

  it('keeps the previous snapshot when a refresh fails', async () => {
    const fetchStatus = vi.fn()
      .mockResolvedValueOnce(status({ branch: 'good' }))
      .mockRejectedValueOnce(new Error('git failed'))
    const store = new WorktreeStatusStore({ fetchStatus })
    await store.ensure(identity)
    await expect(store.refresh(identity)).rejects.toThrow('git failed')
    const snapshot = store.getSnapshot(identity)
    expect(snapshot.status?.branch).toBe('good')
    expect(snapshot.error).toBe('git failed')
    expect(snapshot.loading).toBe(false)
  })

  it('aborts in-flight work when the last subscriber leaves', async () => {
    const pending = deferred<GitStatus>()
    const fetchStatus = vi.fn((_h: string, _w: string, _s: boolean, signal?: AbortSignal) => {
      return new Promise<GitStatus>((resolve, reject) => {
        pending.promise.then(resolve, reject)
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    const store = new WorktreeStatusStore({ fetchStatus })
    const unsubscribe = store.subscribe(identity, () => undefined)
    const request = store.ensure(identity).catch(() => undefined)
    unsubscribe()
    await request
    expect(store.getSnapshot(identity).loading).toBe(false)
  })
})
