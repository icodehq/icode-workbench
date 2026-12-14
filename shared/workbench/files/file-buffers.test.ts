import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_IMAGE_PREVIEW_BYTES } from '@shared/client/image-kinds'
import { OFFICE_PREVIEW_MAX_BYTES } from '@shared/client/office-kinds'
import { bufferKey, fileBuffers } from '@shared/workbench/files/file-buffers'

function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('file buffers', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  let statEtag: string
  let statSize: number
  let deleted: boolean

  beforeEach(() => {
    fileBuffers.resetForTests()
    statEtag = 'etag-1'
    statSize = 10
    deleted = false
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test.local')
      if (url.pathname.endsWith('/files/stat')) {
        if (deleted) {
          return jsonResponse(404, { error: { code: 'path_not_found', message: 'not found' } })
        }
        return jsonResponse(200, {
          path: 'assets/logo.png',
          kind: 'file',
          size: statSize,
          etag: statEtag,
        })
      }
      if (url.pathname.endsWith('/file')) {
        return jsonResponse(200, {
          path: 'README.md',
          data: '# Demo\n',
          size: 7,
          etag: 'text-etag',
          binary: false,
          tooLarge: false,
          missingTrailingNewline: false,
        })
      }
      return jsonResponse(404, {})
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fileBuffers.resetForTests()
  })

  it('loads raster images as metadata only', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')

    expect(buffer.load).toBe('ready')
    expect(buffer.text).toBe('')
    expect(buffer.binary).toBe(true)
    expect(buffer.tooLarge).toBe(false)
    expect(buffer.etag).toBe('etag-1')
    expect(buffer.size).toBe(10)
    expect(fileBuffers.get(key)?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/files/stat'))).toBe(true)
    expect(fetchMock.mock.calls.some(([input]) => new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('marks images above the preview cap without reading them', async () => {
    statSize = MAX_IMAGE_PREVIEW_BYTES + 1
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    expect(buffer.tooLarge).toBe(true)
    expect(buffer.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) => new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('keeps SVG and text on the text read path', async () => {
    const svg = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'assets/logo.svg')
    expect(svg.text).toBe('# Demo\n')
    expect(svg.binary).toBe(false)
    expect(fetchMock.mock.calls.some(([input]) => new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(true)
  })

  it('refreshes raster metadata on watch reconciliation', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    statEtag = 'etag-2'
    statSize = 20
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    const buffer = fileBuffers.get(key)
    expect(buffer?.etag).toBe('etag-2')
    expect(buffer?.size).toBe(20)
    expect(buffer?.disk).toBe('current')
    expect(fileBuffers.get(key)?.text).toBe('')
  })

  it('marks a missing raster image as deleted', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'assets/logo.png')
    deleted = true
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    expect(fileBuffers.get(key)?.disk).toBe('deleted')
  })

  it('loads PDFs as metadata only, with no size cap', async () => {
    statSize = 200 * 1024 * 1024
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')

    expect(buffer.load).toBe('ready')
    expect(buffer.text).toBe('')
    expect(buffer.binary).toBe(true)
    expect(buffer.tooLarge).toBe(false)
    expect(buffer.etag).toBe('etag-1')
    expect(buffer.size).toBe(statSize)
    expect(fileBuffers.get(key)?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('refreshes PDF metadata on watch reconciliation', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    statEtag = 'etag-2'
    statSize = 20
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    const buffer = fileBuffers.get(key)
    expect(buffer?.etag).toBe('etag-2')
    expect(buffer?.size).toBe(20)
    expect(buffer?.disk).toBe('current')
    expect(buffer?.text).toBe('')
  })

  it('marks a missing PDF as deleted and reloads it from stat only', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    deleted = true
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')
    expect(fileBuffers.get(key)?.disk).toBe('deleted')

    deleted = false
    statEtag = 'etag-3'
    statSize = 33
    const outcome = await fileBuffers.reload(key)
    expect(outcome).toEqual({ kind: 'saved', etag: 'etag-3' })
    expect(fileBuffers.get(key)?.etag).toBe('etag-3')
    expect(fileBuffers.get(key)?.size).toBe(33)
    expect(fileBuffers.get(key)?.disk).toBe('current')
    expect(fileBuffers.get(key)?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('re-stats a ready PDF when the tab is reactivated', async () => {
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    statEtag = 'etag-hot-exit'
    statSize = 77
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.pdf')
    expect(buffer.etag).toBe('etag-hot-exit')
    expect(buffer.size).toBe(77)
    expect(buffer.load).toBe('ready')
  })

  it('loads Office documents as metadata only below the preview cap', async () => {
    statSize = OFFICE_PREVIEW_MAX_BYTES - 1
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'docs/spec.docx')
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'docs/spec.docx')

    expect(buffer.load).toBe('ready')
    expect(buffer.text).toBe('')
    expect(buffer.binary).toBe(true)
    expect(buffer.tooLarge).toBe(false)
    expect(buffer.etag).toBe('etag-1')
    expect(buffer.size).toBe(statSize)
    expect(fileBuffers.get(key)?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('marks an Office document above the preview cap as too large', async () => {
    statSize = OFFICE_PREVIEW_MAX_BYTES + 1
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'books/report.xlsx')

    expect(buffer.load).toBe('ready')
    expect(buffer.binary).toBe(true)
    expect(buffer.tooLarge).toBe(true)
    expect(buffer.text).toBe('')
  })

  it('refreshes Office metadata on watch reconciliation without reading bytes', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'slides/deck.pptx')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'slides/deck.pptx')
    statEtag = 'etag-2'
    statSize = 2048
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')

    const buffer = fileBuffers.get(key)
    expect(buffer?.etag).toBe('etag-2')
    expect(buffer?.size).toBe(2048)
    expect(buffer?.disk).toBe('current')
    expect(buffer?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('loads media as metadata only with no preview size cap', async () => {
    statSize = 2 * 1024 * 1024 * 1024
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'clips/demo.mp4')
    const buffer = await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'clips/demo.mp4')

    expect(buffer.load).toBe('ready')
    expect(buffer.text).toBe('')
    expect(buffer.binary).toBe(true)
    expect(buffer.tooLarge).toBe(false)
    expect(buffer.etag).toBe('etag-1')
    expect(buffer.size).toBe(statSize)
    expect(fileBuffers.get(key)?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })

  it('refreshes media metadata on watch reconciliation without reading bytes', async () => {
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'audio/take.flac')
    await fileBuffers.load('hst_1', 'repo_1', 'wt_1', 'audio/take.flac')
    statEtag = 'etag-media'
    statSize = 4096
    await fileBuffers.reconcile('hst_1', 'repo_1', 'wt_1')

    const buffer = fileBuffers.get(key)
    expect(buffer?.etag).toBe('etag-media')
    expect(buffer?.size).toBe(4096)
    expect(buffer?.disk).toBe('current')
    expect(buffer?.tooLarge).toBe(false)
    expect(buffer?.text).toBe('')
    expect(fetchMock.mock.calls.some(([input]) =>
      new URL(String(input), 'http://test.local').pathname.endsWith('/file'))).toBe(false)
  })
})
