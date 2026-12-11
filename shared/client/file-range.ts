import type { FileRangeResult } from './types/files'

/** Largest decoded range the API/host will return (4 MiB). */
export const MAX_FILE_RANGE_BYTES = 4 * 1024 * 1024

/** Default chunk size for callers that do not choose one. */
export const DEFAULT_FILE_RANGE_CHUNK_BYTES = 1024 * 1024

/** A range read failed and the viewer should show an error with Retry. */
export class FileRangeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileRangeError'
  }
}

/** The file changed while it was being read; the viewer must remount. */
export class FileSourceChangedError extends FileRangeError {
  constructor(message = 'File changed while reading') {
    super(message)
    this.name = 'FileSourceChangedError'
  }
}

/** The read was cancelled because the viewer closed or reloaded. */
export class FileRangeAbortError extends FileRangeError {
  constructor(message = 'File range read aborted') {
    super(message)
    this.name = 'FileRangeAbortError'
  }
}

export type FileRangeFetch = (
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<FileRangeResult>

export type FileRangeReader = (
  begin: number,
  end: number,
  signal: AbortSignal,
) => Promise<Uint8Array>

export interface FileRangeReaderOptions {
  /** Full file length when the reader mounted. */
  size: number
  /** ETag when the reader mounted; every response must match. */
  etag: string
  fetchRange: FileRangeFetch
  /** Bytes per API call. Defaults to 1 MiB. */
  chunkSize?: number
  /** Ceiling per API call (the protocol cap). Defaults to 4 MiB. */
  maxRangeBytes?: number
  /** In-flight API calls. Defaults to 4. */
  concurrency?: number
  /** Called once when a response proves the file changed. */
  onSourceChanged?: () => void
  /** Called after each assembled chunk with bytes read and the total range. */
  onProgress?: (read: number, total: number) => void
}

class RangeSemaphore {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly limit: number) {}

  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new FileRangeAbortError())
    if (this.active < this.limit) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = () => {
        const index = this.waiters.indexOf(grant)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new FileRangeAbortError())
      }
      this.waiters.push(grant)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  release(): void {
    const next = this.waiters.shift()
    if (next !== undefined) {
      // The slot transfers to the waiter; `active` is unchanged.
      next()
    } else {
      this.active -= 1
    }
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new FileRangeAbortError()
}

function decodeBase64(data: string): Uint8Array {
  if (data === '') return new Uint8Array(0)
  let binary: string
  try {
    binary = atob(data)
  } catch {
    throw new FileRangeError('Invalid base64 in file range response')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Split one contiguous range into bounded API calls, verify every response
 * describes the mounted file, and assemble the bytes.
 */
export function createFileRangeReader(options: FileRangeReaderOptions): FileRangeReader {
  const size = options.size
  const etag = options.etag ?? ''
  const maxRangeBytes = options.maxRangeBytes ?? MAX_FILE_RANGE_BYTES
  const chunkSize = Math.max(
    1,
    Math.min(options.chunkSize ?? DEFAULT_FILE_RANGE_CHUNK_BYTES, maxRangeBytes),
  )
  const semaphore = new RangeSemaphore(Math.max(1, options.concurrency ?? 4))
  let sourceChangeNotified = false

  const sourceChanged = () => {
    if (sourceChangeNotified) return
    sourceChangeNotified = true
    options.onSourceChanged?.()
  }

  return async (begin, end, signal) => {
    if (
      !Number.isSafeInteger(begin) ||
      !Number.isSafeInteger(end) ||
      begin < 0 ||
      end < begin
    ) {
      throw new FileRangeError(`Invalid file range ${begin}-${end}`)
    }
    throwIfAborted(signal)
    if (begin > size || end > size) {
      sourceChanged()
      throw new FileSourceChangedError()
    }
    const total = end - begin
    const out = new Uint8Array(total)
    options.onProgress?.(0, total)
    let read = 0
    while (read < total) {
      const offset = begin + read
      const length = Math.min(chunkSize, total - read)
      throwIfAborted(signal)
      await semaphore.acquire(signal)
      let response: FileRangeResult
      try {
        throwIfAborted(signal)
        response = await options.fetchRange(offset, length, signal)
      } catch (error) {
        if (signal.aborted) throw new FileRangeAbortError()
        throw error
      } finally {
        semaphore.release()
      }
      throwIfAborted(signal)

      if (response.offset !== offset) {
        throw new FileRangeError(
          `File range response offset ${response.offset} does not match ${offset}`,
        )
      }
      if (response.size !== size) {
        sourceChanged()
        throw new FileSourceChangedError()
      }
      if (etag !== '' && response.etag !== undefined && response.etag !== '' && response.etag !== etag) {
        sourceChanged()
        throw new FileSourceChangedError()
      }
      const bytes = decodeBase64(response.dataB64 ?? '')
      if (bytes.byteLength > length) {
        throw new FileRangeError('File range response is longer than requested')
      }
      if (bytes.byteLength < length) {
        const atEnd = response.eof && offset + bytes.byteLength === size
        if (!atEnd) {
          sourceChanged()
          throw new FileSourceChangedError()
        }
      }
      if (bytes.byteLength === 0) {
        throw new FileRangeError('File ended before the requested range')
      }
      out.set(bytes, read)
      read += bytes.byteLength
      options.onProgress?.(read, total)
    }
    return out
  }
}
