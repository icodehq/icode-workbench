import { Inflate } from 'fflate'

// The DOCX guard is adapted from the MIT-licensed Orca plugin
// (stablyai/orca-plugins, plugins/docx/build/src/archive-budget.js, itself from
// stablyai/orca#35061). It inflates each entry with fflate to verify the real
// size instead of trusting the central directory.

export interface OfficeZipLimits {
  maxEntries: number
  maxEntryBytes: number
  maxTotalBytes: number
}

export const DOCX_ZIP_LIMITS: OfficeZipLimits = {
  maxEntries: 2000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
}

export const XLSX_ZIP_LIMITS: OfficeZipLimits = {
  maxEntries: 10_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
}

export type OfficeZipReason = 'too-large' | 'unsupported' | 'encrypted'

export class OfficeZipError extends Error {
  constructor(readonly reason: OfficeZipReason) {
    super(
      reason === 'too-large'
        ? 'This document expands past the preview size limit.'
        : reason === 'encrypted'
          ? 'This document is password-protected.'
          : 'This document is damaged or uses an unsupported archive format.',
    )
    this.name = 'OfficeZipError'
  }
}

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const CHUNK_BYTES = 16 * 1024
const YIELD_AFTER_MS = 12

export interface InspectOfficeZipOptions {
  verifyInflated?: boolean
  cancelled?: () => boolean
  yieldControl?: () => Promise<void>
}

/**
 * Validate a ZIP central directory, and optionally inflate every entry to
 * confirm the declared uncompressed sizes.
 */
export async function inspectOfficeZip(
  bytes: Uint8Array,
  limits: OfficeZipLimits,
  options: InspectOfficeZipOptions = {},
): Promise<void> {
  const verifyInflated = options.verifyInflated === true
  const cancelled = options.cancelled ?? (() => false)
  const yieldControl = options.yieldControl ?? (() => new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  }))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let lastYield = performance.now()

  const checkpoint = async (): Promise<void> => {
    if (cancelled()) throw new DOMException('Superseded document', 'AbortError')
    if (!verifyInflated) return
    if (performance.now() - lastYield < YIELD_AFTER_MS) return
    await yieldControl()
    lastYield = performance.now()
    if (cancelled()) throw new DOMException('Superseded document', 'AbortError')
  }
  const unsupported = (): never => {
    throw new OfficeZipError('unsupported')
  }
  const tooLarge = (): never => {
    throw new OfficeZipError('too-large')
  }
  const requireRange = (start: number, length: number): void => {
    if (start < 0 || length < 0 || start + length > bytes.byteLength) unsupported()
  }

  if (bytes.byteLength < 22) unsupported()
  let end = -1
  const minEnd = Math.max(0, bytes.byteLength - 22 - 0xffff)
  for (let at = bytes.byteLength - 22; at >= minEnd; at -= 1) {
    if (view.getUint32(at, true) === END) {
      end = at
      break
    }
  }
  if (
    end < 0 ||
    end + 22 > bytes.byteLength ||
    end + 22 + view.getUint16(end + 20, true) !== bytes.byteLength
  ) {
    unsupported()
  }
  const records = view.getUint16(end + 10, true)
  const directorySize = view.getUint32(end + 12, true)
  const directoryOffset = view.getUint32(end + 16, true)
  if (
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    records === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff ||
    directoryOffset + directorySize !== end
  ) {
    unsupported()
  }

  let totalBytes = 0
  let entries = 0
  let cursor = directoryOffset
  while (cursor + 4 <= end && view.getUint32(cursor, true) === CENTRAL) {
    entries += 1
    if (entries > limits.maxEntries) tooLarge()
    requireRange(cursor, 46)
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const declaredSize = view.getUint32(cursor + 24, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    cursor += 46 + nameLength + extraLength + commentLength
    if (cursor > end) unsupported()
    if ((flags & 1) !== 0) throw new OfficeZipError('encrypted')
    if (
      (method !== 0 && method !== 8) ||
      compressedSize === 0xffffffff ||
      declaredSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      unsupported()
    }
    if (declaredSize > limits.maxEntryBytes) tooLarge()
    if (declaredSize > limits.maxTotalBytes - totalBytes) tooLarge()
    totalBytes += declaredSize
    if (!verifyInflated) {
      await checkpoint()
      continue
    }

    requireRange(localOffset, 30)
    if (view.getUint32(localOffset, true) !== LOCAL) unsupported()
    const dataStart =
      localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true)
    requireRange(dataStart, compressedSize)
    const data = bytes.subarray(dataStart, dataStart + compressedSize)
    let actualSize = 0
    const accept = (chunk: Uint8Array): void => {
      actualSize += chunk.byteLength
      if (actualSize > declaredSize) unsupported()
    }
    if (method === 0) {
      accept(data)
    } else {
      try {
        const inflate = new Inflate((chunk) => accept(chunk))
        for (let offset = 0; offset < data.byteLength; offset += CHUNK_BYTES) {
          const next = Math.min(offset + CHUNK_BYTES, data.byteLength)
          inflate.push(
            data.subarray(offset, next) as unknown as Uint8Array<ArrayBuffer>,
            next === data.byteLength,
          )
          await checkpoint()
        }
        if (data.byteLength === 0) {
          inflate.push(data as unknown as Uint8Array<ArrayBuffer>, true)
        }
      } catch (error) {
        if (error instanceof OfficeZipError || (error as { name?: string })?.name === 'AbortError') {
          throw error
        }
        unsupported()
      }
    }
    if (actualSize !== declaredSize) unsupported()
    await checkpoint()
  }
  if (entries === 0 || cursor !== end) unsupported()
}
