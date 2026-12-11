import {
  MAX_FILE_RANGE_BYTES,
  PDF_RANGE_CHUNK_BYTES,
} from '../client/pdf-kinds'
import type { FileRangeResult } from '../client/types/files'

/** A range read failed; the viewer shows a load error and offers Retry. */
export class PdfRangeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfRangeError'
  }
}

/** The file changed while pdf.js was reading it; the viewer must remount. */
export class PdfSourceChangedError extends PdfRangeError {
  constructor(message = 'PDF source changed while reading') {
    super(message)
    this.name = 'PdfSourceChangedError'
  }
}

/** The read was cancelled because the viewer was closed or reloaded. */
export class PdfRangeAbortError extends PdfRangeError {
  constructor(message = 'PDF range read aborted') {
    super(message)
    this.name = 'PdfRangeAbortError'
  }
}

export type PdfRangeFetch = (
  offset: number,
  length: number,
  signal: AbortSignal,
) => Promise<FileRangeResult>

/**
 * pdf.js asks for one contiguous range per `requestDataRange` and expects a
 * single `onDataRange` callback. This reader splits that range into bounded
 * API calls, verifies each response still describes the file it mounted, and
 * returns the assembled bytes.
 */
export type PdfRangeReader = (
  begin: number,
  end: number,
  signal: AbortSignal,
) => Promise<Uint8Array>

export interface PdfRangeReaderOptions {
  /** Full file length when the viewer mounted. */
  size: number
  /** ETag when the viewer mounted; every response must match. */
  etag: string
  fetchRange: PdfRangeFetch
  /** Bytes per API call. Defaults to 1 MiB. */
  chunkSize?: number
  /** Ceiling per API call (the protocol cap). Defaults to 4 MiB. */
  maxRangeBytes?: number
  /** In-flight API calls across all pdf.js requests. Defaults to 4. */
  concurrency?: number
  /** Called once when a response proves the file changed. */
  onSourceChanged?: () => void
}

class RangeSemaphore {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly limit: number) {}

  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new PdfRangeAbortError())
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
        reject(new PdfRangeAbortError())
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
  if (signal.aborted) throw new PdfRangeAbortError()
}

function decodeBase64(data: string): Uint8Array {
  if (data === '') return new Uint8Array(0)
  let binary: string
  try {
    binary = atob(data)
  } catch {
    throw new PdfRangeError('Invalid base64 in PDF range response')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function createPdfRangeReader(options: PdfRangeReaderOptions): PdfRangeReader {
  const size = options.size
  const etag = options.etag ?? ''
  const maxRangeBytes = options.maxRangeBytes ?? MAX_FILE_RANGE_BYTES
  const chunkSize = Math.max(
    1,
    Math.min(options.chunkSize ?? PDF_RANGE_CHUNK_BYTES, maxRangeBytes),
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
      throw new PdfRangeError(`Invalid PDF range ${begin}-${end}`)
    }
    throwIfAborted(signal)
    if (begin > size || end > size) {
      sourceChanged()
      throw new PdfSourceChangedError()
    }
    const total = end - begin
    const out = new Uint8Array(total)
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
        if (signal.aborted) throw new PdfRangeAbortError()
        throw error
      } finally {
        semaphore.release()
      }
      throwIfAborted(signal)

      if (response.offset !== offset) {
        throw new PdfRangeError(
          `PDF range response offset ${response.offset} does not match ${offset}`,
        )
      }
      if (response.size !== size) {
        sourceChanged()
        throw new PdfSourceChangedError()
      }
      if (etag !== '' && response.etag !== undefined && response.etag !== '' && response.etag !== etag) {
        sourceChanged()
        throw new PdfSourceChangedError()
      }
      const bytes = decodeBase64(response.dataB64 ?? '')
      if (bytes.byteLength > length) {
        throw new PdfRangeError('PDF range response is longer than requested')
      }
      if (bytes.byteLength < length) {
        const atEnd = response.eof && offset + bytes.byteLength === size
        if (!atEnd) {
          sourceChanged()
          throw new PdfSourceChangedError()
        }
      }
      if (bytes.byteLength === 0) {
        throw new PdfRangeError('PDF ended before the requested range')
      }
      out.set(bytes, read)
      read += bytes.byteLength
    }
    return out
  }
}
