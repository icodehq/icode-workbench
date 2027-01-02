import { beforeEach, describe, expect, it } from 'vitest'
import {
  FILE_TREE_CACHE_TTL_MS,
  cachedDirectory,
  invalidateCachedDirectories,
  invalidateWorktreeCache,
  isCachedDirectoryFresh,
  listCachedDirectories,
  readCachedScroll,
  readCachedSelection,
  removeCachedDirectoryTree,
  resetFileTreeCacheForTests,
  storeCachedDirectory,
  writeCachedScroll,
  writeCachedSelection,
} from './file-tree-cache'

const identity = { hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1' }
const option = '0\u00001\u0000name\u0000asc'

describe('file-tree-cache', () => {
  beforeEach(() => {
    resetFileTreeCacheForTests()
    localStorage.clear()
  })

  it('stores listings, selection and scroll per worktree with stale invalidation', () => {
    storeCachedDirectory(identity, option, '', [{ name: 'src', path: 'src', kind: 'directory' }])
    writeCachedSelection(identity, option, {
      selected: new Set(['src']),
      anchor: 'src',
      focused: 'src',
    })
    writeCachedScroll(identity, option, 184)
    expect(cachedDirectory(identity, option, '')?.entries).toHaveLength(1)
    expect(isCachedDirectoryFresh(cachedDirectory(identity, option, ''))).toBe(true)
    expect(readCachedSelection(identity, option).selected.has('src')).toBe(true)
    expect(readCachedScroll(identity, option)).toBe(184)

    invalidateCachedDirectories(identity, [''])
    expect(isCachedDirectoryFresh(cachedDirectory(identity, option, ''))).toBe(false)
    expect(cachedDirectory(identity, option, '')?.entries).toHaveLength(1)

    invalidateWorktreeCache(identity)
    expect(isCachedDirectoryFresh(cachedDirectory(identity, option, ''))).toBe(false)
  })

  it('expires entries after the TTL', () => {
    const directory = {
      entries: [],
      storedAt: Date.now() - FILE_TREE_CACHE_TTL_MS - 1,
    }
    expect(isCachedDirectoryFresh(directory)).toBe(false)
  })

  it('evicts cached directories beyond the per-worktree bound', () => {
    for (let index = 0; index < 200; index += 1) {
      storeCachedDirectory(identity, option, `dir-${String(index)}`, [])
    }
    const cached = listCachedDirectories(identity, option)
    expect(cached.length).toBeLessThanOrEqual(160)
    expect(cachedDirectory(identity, option, 'dir-0')).toBeUndefined()
    expect(cachedDirectory(identity, option, 'dir-199')).toBeDefined()
  })

  it('evicts least-recently-used worktrees beyond the global bound', () => {
    for (let index = 0; index < 10; index += 1) {
      storeCachedDirectory(
        { hostId: 'hst_1', repoId: 'repo_1', worktreeId: `wt_${String(index)}` },
        option,
        '',
        [],
      )
    }
    expect(listCachedDirectories({ hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_0' }, option))
      .toEqual([])
    expect(listCachedDirectories({ hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_9' }, option))
      .toHaveLength(1)
  })

  it('drops cached directories when the listing options change', () => {
    storeCachedDirectory(identity, option, '', [])
    expect(cachedDirectory(identity, '0\u00000\u0000name\u0000asc', '')).toBeUndefined()
    storeCachedDirectory(identity, '0\u00000\u0000name\u0000asc', '', [])
    expect(cachedDirectory(identity, option, '')).toBeUndefined()
  })

  it('removes a directory subtree', () => {
    storeCachedDirectory(identity, option, 'src', [])
    storeCachedDirectory(identity, option, 'src/nested', [])
    storeCachedDirectory(identity, option, 'docs', [])
    removeCachedDirectoryTree(identity, 'src')
    expect(cachedDirectory(identity, option, 'src')).toBeUndefined()
    expect(cachedDirectory(identity, option, 'src/nested')).toBeUndefined()
    expect(cachedDirectory(identity, option, 'docs')).toBeDefined()
  })

  it('drops the in-memory cache when storage is cleared', () => {
    storeCachedDirectory(identity, option, '', [])
    localStorage.clear()
    expect(listCachedDirectories(identity, option)).toEqual([])
  })
})
