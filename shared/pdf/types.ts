import type { PdfRangeReader } from './pdf-range'

/** Translated strings supplied by the host app. */
export interface PdfLabels {
  loading: string
  loadFailed: string
  passwordProtected: string
  invalidPdf: string
  rangeFailed: string
  changedOnDisk: string
  retry: string
  zoomIn: string
  zoomOut: string
  fitWidth: string
  find: string
  findPlaceholder: string
  previousMatch: string
  nextMatch: string
  noMatches: string
  matchCount: (current: number, total: number) => string
  previousPage: string
  nextPage: string
  pageOf: (page: number, total: number) => string
  closeFind: string
}

export interface PdfPreviewProps {
  /** Full file length in bytes when the viewer mounted. */
  size: number
  /** ETag when the viewer mounted; the parent remounts when it changes. */
  etag: string
  /** Bounded byte reader; the viewer never fetches on its own. */
  readRange: PdfRangeReader
  labels: PdfLabels
  /** Shown in the toolbar and error states. */
  fileName: string
  /** localStorage key for the zoom preference; omit to disable persistence. */
  scaleKey?: string
  /** In-memory scroll cache key, typically host/worktree/path. */
  scrollKey?: string
}
