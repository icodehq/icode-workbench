import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copyFilePaths,
  imagePreviewPath,
  listFiles,
  moveFiles,
  readFile,
  readFileRange,
  removeFiles,
  writeFile,
} from './files'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const listing = {
  path: 'src',
  entries: [
    { name: 'main.ts', path: 'src/main.ts', kind: 'file', size: 42 },
    { name: 'ui', path: 'src/ui', kind: 'directory' },
  ],
  truncated: false,
}

const content = {
  path: 'src/main.ts',
  data: 'console.log("hi")\n',
  size: 18,
  etag: 'abc',
  binary: false,
  tooLarge: false,
  missingTrailingNewline: false,
}

describe('file api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists the worktree root without a path query', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, listing))

    const result = await listFiles('host/one', 'wt/two', '')

    expect(result).toEqual(listing)
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/host%2Fone/worktrees/wt%2Ftwo/files',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('encodes a nested directory and reads one file', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, listing))

    await listFiles('hst_1', 'wt_1', 'src/ui')
    const [listPath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(listPath).toBe('/v1/hosts/hst_1/worktrees/wt_1/files?path=src%2Fui')

    fetchMock.mockResolvedValue(jsonResponse(200, content))
    const result = await readFile('hst_1', 'wt_1', 'src/main.ts')
    expect(result).toEqual(content)
    const [readPath] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(readPath).toBe('/v1/hosts/hst_1/worktrees/wt_1/file?path=src%2Fmain.ts')
  })

  it('builds a raw image preview URL with an optional version', () => {
    expect(imagePreviewPath('hst_1', 'wt_1', 'assets/logo.png', 'sha256:abc'))
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/preview?path=assets%2Flogo.png&v=sha256%3Aabc')
    expect(imagePreviewPath('hst/one', 'wt two', 'a b.png'))
      .toBe('/v1/hosts/hst%2Fone/worktrees/wt%20two/file/preview?path=a+b.png')
  })

  it('reads a bounded PDF range with offset and length', async () => {
    const range = {
      path: 'docs/spec.pdf',
      offset: 1024,
      length: 3,
      size: 4096,
      eof: false,
      dataB64: 'JVBE',
      etag: 'sha256:doc',
    }
    fetchMock.mockResolvedValue(jsonResponse(200, range))

    const result = await readFileRange('hst_1', 'wt_1', 'docs/spec.pdf', 1024, 3)

    expect(result).toEqual(range)
    const [rangePath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(rangePath).toBe(
      '/v1/hosts/hst_1/worktrees/wt_1/file/range?path=docs%2Fspec.pdf&offset=1024&length=3',
    )
  })

  it('preserves file error codes', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, {
      error: { code: 'path_not_found', message: 'path not found' },
    }))

    await expect(readFile('hst_1', 'wt_1', 'missing.ts')).rejects.toMatchObject({
      status: 404,
      code: 'path_not_found',
    })
  })

  it('maps expected ETags to write preconditions', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { size: 3, etag: 'next' }))

    await writeFile('hst_1', 'wt_1', {
      path: 'a.ts',
      data: 'one',
      expectedEtag: 'etag-1',
    })
    await writeFile('hst_1', 'wt_1', {
      path: 'b.ts',
      data: 'two',
      expectedEtag: null,
    })
    await writeFile('hst_1', 'wt_1', { path: 'c.ts', data: 'three' })

    const bodies = fetchMock.mock.calls.map((call) => {
      const init = call[1] as RequestInit
      return { url: call[0], method: init.method, body: JSON.parse(String(init.body)) }
    })
    expect(bodies[0]).toEqual({
      url: '/v1/hosts/hst_1/worktrees/wt_1/files/write',
      method: 'POST',
      body: { path: 'a.ts', data: 'one', precondition: 'match', expectedEtag: 'etag-1' },
    })
    expect(bodies[1]?.body).toEqual({ path: 'b.ts', data: 'two', precondition: 'create' })
    expect(bodies[2]?.body).toEqual({ path: 'c.ts', data: 'three' })
  })

  it('surfaces conflict details from a failed write', async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, {
      error: {
        code: 'changed_on_disk',
        message: 'file changed on disk',
        details: { currentEtag: 'etag-2', missing: false },
      },
    }))

    await expect(writeFile('hst_1', 'wt_1', {
      path: 'a.ts',
      data: 'one',
      expectedEtag: 'etag-1',
    })).rejects.toMatchObject({
      status: 409,
      code: 'changed_on_disk',
      details: { currentEtag: 'etag-2', missing: false },
    })
  })

  it('posts transfer, copy-path, and remove requests', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { results: [], paths: [] }))

    await moveFiles('hst_1', 'wt_1', [{ from: 'a.ts', to: 'b.ts' }])
    await copyFilePaths('hst_1', 'wt_1', ['a.ts'], 'relative')
    await removeFiles('hst_1', 'wt_1', ['a.ts'], true)

    const calls = fetchMock.mock.calls.map((call) => ({
      url: call[0],
      body: JSON.parse(String((call[1] as RequestInit).body)),
    }))
    expect(calls[0]).toMatchObject({
      url: '/v1/hosts/hst_1/worktrees/wt_1/files/move',
      body: { items: [{ from: 'a.ts', to: 'b.ts' }] },
    })
    expect(calls[1]).toMatchObject({
      url: '/v1/hosts/hst_1/worktrees/wt_1/files/copyPaths',
      body: { paths: ['a.ts'], format: 'relative' },
    })
    expect(calls[2]).toMatchObject({
      url: '/v1/hosts/hst_1/worktrees/wt_1/files/remove',
      body: { paths: ['a.ts'], missingOk: true },
    })
  })
})
