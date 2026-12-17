import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileRangeAbortError, FileSourceChangedError } from '../file-range'
import {
  abortFileUpload,
  authorizeHtmlPreviewDirectory,
  beginFileUpload,
  completeFileUpload,
  copyFilePaths,
  createHtmlPreviewGrant,
  fileDownloadPath,
  getFileIndex,
  htmlPreviewSrc,
  imagePreviewPath,
  listFiles,
  listHtmlPreviewDirectories,
  mediaPreviewPath,
  moveFiles,
  probeHtmlPreview,
  readFile,
  readFileRange,
  readWholeFile,
  removeFiles,
  revokeHtmlPreviewGrant,
  uploadFileChunk,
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

  it('passes list filters and pagination through the query string', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...listing, total: 12 }))

    await listFiles('hst_1', 'wt_1', 'src', {
      hideIgnored: true,
      hideDotfiles: true,
      offset: 10,
      limit: 5,
      revision: 'rev-1',
    })

    const [listPath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(listPath).toBe(
      '/v1/hosts/hst_1/worktrees/wt_1/files?path=src&hideIgnored=true&hideDotfiles=true&offset=10&limit=5&revision=rev-1',
    )
  })

  it('passes list sort options through the query string', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, listing))
    await listFiles('hst_1', 'wt_1', 'src', { sort: 'modified', direction: 'desc' })
    const [listPath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(listPath).toBe(
      '/v1/hosts/hst_1/worktrees/wt_1/files?path=src&sort=modified&direction=desc',
    )
  })

  it('passes host-side file index filters through the query string', async () => {
    const index = {
      paths: ['src/components/Button.tsx'],
      truncated: false,
      total: 1,
      filtered: true,
      builtAt: 1,
    }
    fetchMock.mockResolvedValue(jsonResponse(200, index))

    const result = await getFileIndex('hst_1', 'wt_1', {
      hideIgnored: true,
      hideDotfiles: false,
      query: ' button ',
      scope: 'src',
      limit: 500,
      force: true,
    })

    expect(result).toEqual(index)
    const [indexPath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(indexPath).toBe(
      '/v1/hosts/hst_1/worktrees/wt_1/file-index?hideIgnored=true&q=button&scope=src&limit=500&force=true',
    )
  })

  it('loads the host file index route', async () => {
    const index = { paths: ['README.md', 'src/main.ts'], truncated: false, builtAt: 1 }
    fetchMock.mockResolvedValue(jsonResponse(200, index))

    const result = await getFileIndex('hst_1', 'wt_1')

    expect(result).toEqual(index)
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/hosts/hst_1/worktrees/wt_1/file-index',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('passes file index visibility flags through the query string', async () => {
    const index = { paths: ['src/main.ts'], truncated: false, builtAt: 1 }
    fetchMock.mockResolvedValue(jsonResponse(200, index))

    await getFileIndex('hst_1', 'wt_1', { hideIgnored: true, hideDotfiles: true })

    const [indexPath] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(indexPath).toBe(
      '/v1/hosts/hst_1/worktrees/wt_1/file-index?hideIgnored=true&hideDotfiles=true',
    )
  })

  it('builds a raw image preview URL with an optional version', () => {
    expect(imagePreviewPath('hst_1', 'wt_1', 'assets/logo.png', 'sha256:abc'))
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/preview?path=assets%2Flogo.png&v=sha256%3Aabc')
    expect(imagePreviewPath('hst/one', 'wt two', 'a b.png'))
      .toBe('/v1/hosts/hst%2Fone/worktrees/wt%20two/file/preview?path=a+b.png')
  })

  it('builds an inline media preview URL with an optional version', () => {
    expect(mediaPreviewPath('hst_1', 'wt_1', 'clips/demo.mp4', 'etag-1:2'))
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/media?path=clips%2Fdemo.mp4&v=etag-1%3A2')
    expect(mediaPreviewPath('hst/one', 'wt two', 'a b.mp3'))
      .toBe('/v1/hosts/hst%2Fone/worktrees/wt%20two/file/media?path=a+b.mp3')
  })

  it('mints, probes, and revokes an HTML preview grant', async () => {
    const grant = {
      grantId: 'grant-1',
      url: '/v1/html-preview/grant-1/docs/index.html',
      expiresAtMillis: 1_700_000_000_000,
    }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, grant))
    await expect(createHtmlPreviewGrant('hst/one', 'wt/two', 'docs/index.html'))
      .resolves.toEqual(grant)
    const [grantPath, grantInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(grantPath).toBe('/v1/hosts/hst%2Fone/worktrees/wt%2Ftwo/file/html-preview-grant')
    expect(grantInit).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ path: 'docs/index.html' }),
      credentials: 'same-origin',
    })

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))
    await expect(probeHtmlPreview(grant.url)).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/v1/html-preview/grant-1/docs/index.html')
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'HEAD',
      credentials: 'same-origin',
    })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    await expect(revokeHtmlPreviewGrant('hst_1', 'wt_1', 'grant-1'))
      .resolves.toEqual({ ok: true })
    expect(fetchMock.mock.calls[2]?.[0])
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/html-preview-grant/grant-1')
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: 'DELETE' })
  })

  it('lists and authorizes preview folders outside the initial grant root', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { directories: ['shared'] }))
    await expect(listHtmlPreviewDirectories('hst_1', 'wt_1', 'grant-1'))
      .resolves.toEqual({ directories: ['shared'] })
    expect(fetchMock.mock.calls[0]?.[0])
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/html-preview-grant/grant-1/requests')
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: 'same-origin' })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    await expect(authorizeHtmlPreviewDirectory('hst_1', 'wt_1', 'grant-1', 'shared'))
      .resolves.toEqual({ ok: true })
    expect(fetchMock.mock.calls[1]?.[0])
      .toBe('/v1/hosts/hst_1/worktrees/wt_1/file/html-preview-grant/grant-1/directories')
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ path: 'shared' }),
    })
  })

  it('builds an HTML preview source URL with its reload version', () => {
    expect(htmlPreviewSrc('/v1/html-preview/grant-1/docs/index.html', 'etag-1:2:9'))
      .toBe('/v1/html-preview/grant-1/docs/index.html?v=etag-1%3A2%3A9')
    expect(htmlPreviewSrc('/v1/html-preview/grant-1/docs/index.html'))
      .toBe('/v1/html-preview/grant-1/docs/index.html')
  })

  it('preserves preview errors from the HEAD probe', async () => {
    fetchMock.mockResolvedValue(jsonResponse(413, {
      error: { code: 'file_too_large', message: 'file is too large to preview' },
    }))
    await expect(probeHtmlPreview('/v1/html-preview/grant-1/docs/index.html'))
      .rejects.toMatchObject({ status: 413, code: 'file_too_large' })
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

function base64(data: Uint8Array): string {
  let binary = ''
  for (const byte of data) binary += String.fromCharCode(byte)
  return btoa(binary)
}

describe('readWholeFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('assembles the whole file through bounded range reads', async () => {
    const source = Uint8Array.from({ length: 10 }, (_, index) => index)
    const urls: URL[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test.local')
      urls.push(url)
      const offset = Number(url.searchParams.get('offset'))
      const length = Number(url.searchParams.get('length'))
      const chunk = source.slice(offset, offset + length)
      return jsonResponse(200, {
        path: 'docs/spec.docx',
        offset,
        length: chunk.byteLength,
        size: source.byteLength,
        eof: offset + chunk.byteLength >= source.byteLength,
        dataB64: base64(chunk),
        etag: 'etag-1',
      })
    }))

    const progress: Array<[number, number]> = []
    const bytes = await readWholeFile('hst_1', 'wt_1', 'docs/spec.docx', {
      size: 10,
      etag: 'etag-1',
      onProgress: (read, total) => progress.push([read, total]),
    })

    expect(Array.from(bytes)).toEqual(Array.from(source))
    expect(progress).toEqual([
      [0, 10],
      [10, 10],
    ])
    expect(urls).toHaveLength(1)
    expect(urls[0]?.pathname).toBe('/v1/hosts/hst_1/worktrees/wt_1/file/range')
    expect(urls[0]?.searchParams.get('path')).toBe('docs/spec.docx')
    expect(urls[0]?.searchParams.get('offset')).toBe('0')
    expect(urls[0]?.searchParams.get('length')).toBe('10')
  })

  it('returns no bytes for an empty file without fetching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const bytes = await readWholeFile('hst_1', 'wt_1', 'empty.docx', {
      size: 0,
      etag: '',
    })

    expect(bytes.byteLength).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects when the file changed while reading', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {
      path: 'docs/spec.docx',
      offset: 0,
      length: 4,
      size: 5,
      eof: false,
      dataB64: base64(Uint8Array.of(1, 2, 3, 4)),
      etag: 'etag-1',
    })))

    await expect(readWholeFile('hst_1', 'wt_1', 'docs/spec.docx', {
      size: 4,
      etag: 'etag-1',
    })).rejects.toBeInstanceOf(FileSourceChangedError)
  })

  it('aborts before fetching when the signal is already aborted', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort()

    await expect(readWholeFile('hst_1', 'wt_1', 'docs/spec.docx', {
      size: 4,
      etag: 'etag-1',
      signal: controller.signal,
    })).rejects.toBeInstanceOf(FileRangeAbortError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('fileDownloadPath', () => {
  it('encodes the host, worktree, and path', () => {
    const path = fileDownloadPath('host/1', 'wt 2', 'docs/Quarter 1.xlsx')
    expect(path).toContain('/v1/hosts/host%2F1/worktrees/wt%202/file/download?')
    expect(path).toContain('path=docs%2FQuarter+1.xlsx')
  })


})

describe('file upload api', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('starts, chunks, completes, and aborts a file upload', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { uploadId: 'up/1', chunkSize: 1048576 }))
    const begun = await beginFileUpload('hst_1', 'wt_1', {
      directory: 'src/ui',
      name: 'a.txt',
      size: 5,
    })
    expect(begun).toEqual({ uploadId: 'up/1', chunkSize: 1048576 })
    let [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/hst_1/worktrees/wt_1/files/uploads')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      directory: 'src/ui', name: 'a.txt', size: 5,
    })

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { received: 3 }))
    const chunk = new Blob(['abc'], { type: 'application/octet-stream' })
    await uploadFileChunk('hst_1', 'wt_1', 'up/1', 0, chunk)
    ;[path, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/hst_1/worktrees/wt_1/files/uploads/up%2F1/chunks?offset=0')
    expect(init.method).toBe('PUT')
    expect(init.body).toBe(chunk)
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/octet-stream')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { path: 'src/ui/a.txt', renamed: false, size: 5 }))
    const completed = await completeFileUpload('hst_1', 'wt_1', 'up/1')
    expect(completed).toEqual({ path: 'src/ui/a.txt', renamed: false, size: 5 })
    ;[path, init] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/hst_1/worktrees/wt_1/files/uploads/up%2F1/complete')
    expect(init.method).toBe('POST')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    await abortFileUpload('hst_1', 'wt_1', 'up/1')
    ;[path, init] = fetchMock.mock.calls[3] as [string, RequestInit]
    expect(path).toBe('/v1/hosts/hst_1/worktrees/wt_1/files/uploads/up%2F1')
    expect(init.method).toBe('DELETE')
  })
})
