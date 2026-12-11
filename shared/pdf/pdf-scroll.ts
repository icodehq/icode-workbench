// Adapted from Orca (MIT, Lovecast Inc.) pdf-view-position.ts. The scroll
// cache is module-local here; Orca stores it in its editor state cache.

/** Last-reader position for a PDF, restored when the tab is revisited. */
export interface PdfViewPosition {
  pageNumber: number
  top: number
  left: number
}

/** Argument object for pdf.js `PDFViewer.scrollPageIntoView`. */
export interface PdfScrollDestination {
  pageNumber: number
  destArray: unknown[]
  ignoreDestinationZoom: true
  allowNegativeOffset: true
}

const CACHE_LIMIT = 32
const cache = new Map<string, PdfViewPosition>()

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Validate untyped pdf.js location payloads; bad shapes disable restoration. */
export function readPdfViewPosition(location: unknown): PdfViewPosition | null {
  if (typeof location !== 'object' || location === null) return null
  const { pageNumber, top, left } = location as Record<string, unknown>
  if (!isFiniteNumber(pageNumber) || !Number.isInteger(pageNumber) || pageNumber < 1) {
    return null
  }
  if (!isFiniteNumber(top) || !isFiniteNumber(left)) return null
  return { pageNumber, top, left }
}

export function getPdfViewPosition(key: string | undefined): PdfViewPosition | undefined {
  if (key === undefined || key === '') return undefined
  const position = cache.get(key)
  if (position === undefined) return undefined
  // Refresh recency.
  cache.delete(key)
  cache.set(key, position)
  return position
}

export function setPdfViewPosition(key: string, position: PdfViewPosition): void {
  cache.delete(key)
  cache.set(key, position)
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export function buildPdfScrollDestination(position: PdfViewPosition): PdfScrollDestination {
  return {
    pageNumber: position.pageNumber,
    // The page-ref slot is unused; null zoom plus ignoreDestinationZoom preserves scale.
    destArray: [null, { name: 'XYZ' }, position.left, position.top, null],
    ignoreDestinationZoom: true,
    allowNegativeOffset: true,
  }
}

/** If a change on disk shrinks the document, restore to its last page. */
export function clampPdfViewPosition(
  position: PdfViewPosition,
  pagesCount: number,
): PdfViewPosition | null {
  if (!isFiniteNumber(pagesCount) || pagesCount < 1) return null
  const pageNumber = Math.min(Math.max(position.pageNumber, 1), Math.floor(pagesCount))
  return pageNumber === position.pageNumber ? position : { ...position, pageNumber }
}

const FLUSH_MS = 150

export interface PdfViewPositionRecorder {
  arm: () => void
  record: (location: unknown) => void
  dispose: () => void
}

/**
 * Record armed positions with a short debounce. `arm` is delayed until any
 * provisional scroll restoration is done so it cannot overwrite the cache.
 */
export function createPdfViewPositionRecorder(
  key: string,
): PdfViewPositionRecorder {
  let armed = false
  let disposed = false
  let pending: PdfViewPosition | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = (): void => {
    if (pending !== null) setPdfViewPosition(key, pending)
  }

  return {
    arm: () => {
      armed = true
    },
    record: (location) => {
      if (!armed || disposed) return
      const position = readPdfViewPosition(location)
      if (position === null) return
      pending = position
      if (timer !== null) return
      timer = setTimeout(() => {
        timer = null
        flush()
      }, FLUSH_MS)
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      flush()
    },
  }
}
