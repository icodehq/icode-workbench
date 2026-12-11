import { describe, expect, it } from 'vitest'

import {
  FileRangeAbortError,
  FileRangeError,
  FileSourceChangedError,
  createFileRangeReader,
} from './file-range'
import type { FileRangeResult } from './types/files'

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
    path: 'deck.pptx',
    offset,
    length: chunk.byteLength,
    size: source.byteLength,
    eof: offset + chunk.byteLength >= source.byteLength,
    dataB64: base64(chunk),
    etag,
  }
}

describe('createFileRangeReader progress', () => {
  it('reports zero and then the assembled byte count after each chunk', async () => {
    const source = bytesOf(10)
    const progress: Array<[number, number]> = []
    const reader = createFileRangeReader({
      size: 10,
      etag: 'sha256:file',
      chunkSize: 4,
      fetchRange: async (offset, length) => responseFor(source, offset, length),
      onProgress: (read, total) => progress.push([read, total]),
    })

    const result = await reader(0, 10, new AbortController().signal)

    expect(Array.from(result)).toEqual(Array.from(source))
    expect(progress).toEqual([
      [0, 10],
      [4, 10],
      [8, 10],
      [10, 10],
    ])
  })

  it('reports a zero total for an empty range', async () => {
    const progress: Array<[number, number]> = []
    const reader = createFileRangeReader({
      size: 10,
      etag: 'sha256:file',
      fetchRange: async () => {
        throw new Error('must not fetch')
      },
      onProgress: (read, total) => progress.push([read, total]),
    })

    const result = await reader(4, 4, new AbortController().signal)

    expect(result.byteLength).toBe(0)
    expect(progress).toEqual([[0, 0]])
  })

  it('clamps the chunk size to the protocol maximum', async () => {
    const source = bytesOf(10)
    const calls: Array<[number, number]> = []
    const reader = createFileRangeReader({
      size: 10,
      etag: 'sha256:file',
      chunkSize: 1024,
      maxRangeBytes: 4,
      fetchRange: async (offset, length) => {
        calls.push([offset, length])
        return responseFor(source, offset, length)
      },
    })

    await reader(0, 10, new AbortController().signal)
    expect(calls).toEqual([
      [0, 4],
      [4, 4],
      [8, 2],
    ])
  })

  it('rejects a source change without emitting a partial result', async () => {
    const source = bytesOf(8)
    const reader = createFileRangeReader({
      size: 8,
      etag: 'sha256:file',
      chunkSize: 4,
      fetchRange: async (offset, length) => ({
        ...responseFor(source, offset, length),
        size: 9,
      }),
    })

    await expect(
      reader(0, 8, new AbortController().signal),
    ).rejects.toBeInstanceOf(FileSourceChangedError)
  })

  it('rejects invalid offsets and malformed base64', async () => {
    const reader = createFileRangeReader({
      size: 4,
      etag: 'sha256:file',
      fetchRange: async (offset) => ({
        path: 'deck.pptx',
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
    ).rejects.toBeInstanceOf(FileRangeError)
  })

  it('aborts before the first fetch', async () => {
    let fetched = false
    const reader = createFileRangeReader({
      size: 4,
      etag: 'sha256:file',
      fetchRange: async () => {
        fetched = true
        throw new Error('must not fetch')
      },
    })
    const controller = new AbortController()
    controller.abort()

    await expect(reader(0, 4, controller.signal)).rejects.toBeInstanceOf(FileRangeAbortError)
    expect(fetched).toBe(false)
  })
})
