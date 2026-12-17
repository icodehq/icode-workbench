import { beforeEach, describe, expect, it, vi } from 'vitest'

const filesApi = vi.hoisted(() => ({
  getFileIndex: vi.fn(),
  listFiles: vi.fn(),
}))
vi.mock('@shared/client/api/files', () => filesApi)

import { invalidateFileIndex, loadFileIndex } from './quick-open'

describe('quick-open file index', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('caches the host index until invalidated', async () => {
    filesApi.getFileIndex.mockResolvedValue({
      paths: ['src/main.ts'],
      truncated: false,
      builtAt: 1,
    })
    const first = await loadFileIndex('hst_1', 'wt_1')
    const second = await loadFileIndex('hst_1', 'wt_1')
    expect(first.paths).toEqual(['src/main.ts'])
    expect(second.paths).toEqual(['src/main.ts'])
    expect(filesApi.getFileIndex).toHaveBeenCalledTimes(1)

    invalidateFileIndex('hst_1', 'wt_1')
    await loadFileIndex('hst_1', 'wt_1')
    expect(filesApi.getFileIndex).toHaveBeenCalledTimes(2)
  })

  it('falls back to a bounded crawl when the host index route fails', async () => {
    filesApi.getFileIndex.mockRejectedValue(new Error('not found'))
    filesApi.listFiles.mockImplementation(async (_hostId: string, _worktreeId: string, path: string) => ({
      path,
      entries: path === ''
        ? [{ name: 'src', path: 'src', kind: 'directory' }]
        : [{ name: 'main.ts', path: 'src/main.ts', kind: 'file' }],
      truncated: false,
    }))
    const snapshot = await loadFileIndex('hst_2', 'wt_2')
    expect(snapshot.paths).toEqual(['src/main.ts'])
    expect(filesApi.listFiles).toHaveBeenCalled()
  })
})
