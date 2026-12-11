import { describe, expect, it, vi } from 'vitest'

import type { FileRangeResult } from '../client/types/files'
import {
  PdfRangeAbortError,
  PdfRangeError,
  PdfSourceChangedError,
  createPdfRangeReader,
  type PdfRangeFetch,
} from './pdf-range'

function bytesOf(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => index % 251)
}

function base64(data: Uint8Array): string {
  let binary = ''
  for (const byte of data) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function responseFor(
  source: Uint8Array,
  offset: number,
  length: number,
  etag = 'sha256:file',
): FileRangeResult {
  const chunk = source.slice(offset, offset + length)
  return {
    path: 'doc.pdf',
    offset,
    length: chunk.byteLength,
    size: source.byteLength,
    eof: offset + chunk.byteLength >= source.byteLength,
    dataB64: base64(chunk),
    etag,
  }
}

function collectingFetch(source: Uint8Array): {
  fetchRange: PdfRangeFetch
  calls: Array<[number, number]>
} {
  const calls: Array<[number, number]> = []
  const fetchRange: PdfRangeFetch = async (offset, length) => {
    calls.push([offset, length])
    return responseFor(source, offset, length)
  }
  return { fetchRange, calls }
}

describe('createPdfRangeReader', () => {
  it('splits a large range into bounded calls and assembles it', async () => {
    const source = bytesOf(12)
    const { fetchRange, calls } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange,
      chunkSize: 4,
    })

    const result = await reader(0, 12, new AbortController().signal)

    expect(Array.from(result)).toEqual(Array.from(source))
    expect(calls).toEqual([
      [0, 4],
      [4, 4],
      [8, 4],
    ])
  })

  it('handles ranges that do not start on a chunk boundary', async () => {
    const source = bytesOf(12)
    const { fetchRange, calls } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange,
      chunkSize: 4,
    })

    const result = await reader(2, 9, new AbortController().signal)

    expect(Array.from(result)).toEqual(Array.from(source.slice(2, 9)))
    expect(calls).toEqual([
      [2, 4],
      [6, 3],
    ])
  })

  it('accepts a short final chunk only at EOF', async () => {
    const source = bytesOf(10)
    const { fetchRange } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange,
      chunkSize: 4,
    })

    const result = await reader(8, 10, new AbortController().signal)
    expect(Array.from(result)).toEqual([8, 9])

    const truncated = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange: async (offset, length) => ({
        ...responseFor(source, offset, length),
        length: 1,
        eof: false,
        dataB64: base64(source.slice(offset, offset + 1)),
      }),
      chunkSize: 4,
    })
    await expect(
      truncated(0, 10, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfSourceChangedError)
  })

  it('rejects when the file size changes during a read', async () => {
    const source = bytesOf(8)
    const onSourceChanged = vi.fn()
    const { fetchRange } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange: async (offset, length) => {
        const response = await fetchRange(offset, length)
        return { ...response, size: source.byteLength + 1 }
      },
      chunkSize: 4,
      onSourceChanged,
    })

    await expect(
      reader(0, 8, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfSourceChangedError)
    expect(onSourceChanged).toHaveBeenCalledTimes(1)

    // A later attempt must not notify twice.
    await expect(
      reader(0, 8, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfSourceChangedError)
    expect(onSourceChanged).toHaveBeenCalledTimes(1)
  })

  it('rejects when the ETag changes during a read', async () => {
    const source = bytesOf(8)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:before',
      fetchRange: async (offset, length) =>
        responseFor(source, offset, length, 'sha256:after'),
    })

    await expect(
      reader(0, 8, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfSourceChangedError)
  })

  it('allows responses without an ETag', async () => {
    const source = bytesOf(8)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:before',
      fetchRange: async (offset, length) => {
        const response = responseFor(source, offset, length)
        delete response.etag
        return response
      },
    })

    const result = await reader(0, 8, new AbortController().signal)
    expect(Array.from(result)).toEqual(Array.from(source))
  })

  it('rejects invalid and out-of-bounds ranges', async () => {
    const source = bytesOf(8)
    const { fetchRange } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange,
    })

    await expect(
      reader(-1, 4, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfRangeError)
    await expect(
      reader(4, 2, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfRangeError)
    await expect(
      reader(0, 9, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfSourceChangedError)
  })

  it('aborts before and during a fetch', async () => {
    const source = bytesOf(8)
    const { fetchRange } = collectingFetch(source)
    const reader = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange,
    })

    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      reader(0, 4, preAborted.signal),
    ).rejects.toBeInstanceOf(PdfRangeAbortError)

    const inFlight = new AbortController()
    const pending = createPdfRangeReader({
      size: source.byteLength,
      etag: 'sha256:file',
      fetchRange: (_offset, _length, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    })
    const promise = pending(0, 4, inFlight.signal)
    inFlight.abort()
    await expect(promise).rejects.toBeInstanceOf(PdfRangeAbortError)
  })

  it('rejects malformed base64', async () => {
    const reader = createPdfRangeReader({
      size: 4,
      etag: 'sha256:file',
      fetchRange: async (offset) => ({
        path: 'doc.pdf',
        offset,
        length: 4,
        size: 4,
        eof: true,
        dataB64: '!!not-base64!!',
        etag: 'sha256:file',
      }),
    })
    await expect(
      reader(0, 4, new AbortController().signal),
    ).rejects.toBeInstanceOf(PdfRangeError)
  })
})
