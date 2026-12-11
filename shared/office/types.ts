import type { OfficeKind } from '../client/office-kinds'

/** Translated strings supplied by the host app. */
export interface OfficeLabels {
  loading: string
  loadFailed: string
  invalidFile: string
  passwordProtected: string
  rangeFailed: string
  changedOnDisk: string
  tooComplex: string
  retry: string
  download: string
  openExternally: string
  saveCopy: string
  macroWarningTitle: string
  macroWarningBody: string
  cancel: string
  continueAction: string
  zoomIn: string
  zoomOut: string
  fitWidth: string
  fitPage: string
  find: string
  findPlaceholder: string
  closeFind: string
  previousMatch: string
  nextMatch: string
  noMatches: string
  matchCount: (current: number, total: number) => string
  previousSlide: string
  nextSlide: string
  slideOf: (current: number, total: number) => string
  sheetOf: (current: number, total: number) => string
  truncated: string
  emptySheet: string
  mergedNote: string
}

export interface OfficeSurfaceProps {
  bytes: Uint8Array
  fileName: string
  labels: OfficeLabels
}

export interface OfficePreviewProps {
  kind: OfficeKind
  size: number
  etag: string
  fileName: string
  labels: OfficeLabels
  readBytes: (
    signal: AbortSignal,
    onProgress: (read: number, total: number) => void,
  ) => Promise<Uint8Array>
  onSourceChanged?: () => void
  onDownload?: () => void
  onOpenExternal?: () => void
}

export type OfficeErrorKind =
  | 'invalid'
  | 'password'
  | 'range'
  | 'changed'
  | 'too-complex'
  | 'failed'
