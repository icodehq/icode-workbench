export type FileEntryKind = 'file' | 'directory'

export interface FileEntry {
  name: string
  path: string
  kind: FileEntryKind
  size?: number
  modifiedAtMillis?: number
  /** True when Git ignore rules hide this entry from the default tree. */
  ignored?: boolean
}

export interface FileListing {
  path: string
  entries: FileEntry[]
  truncated: boolean
  /** Matching entries before pagination; absent from older hosts. */
  total?: number
  /** Opaque directory snapshot token for consistent Load more. */
  revision?: string
  /** True when the requested revision changed; entries is the new first page. */
  stale?: boolean
}

/** A short-lived read-only capability URL for one HTML preview document. */
export interface HtmlPreviewGrant {
  grantId: string
  url: string
  expiresAtMillis: number
}

export interface FileContent {
  path: string
  data?: string
  size: number
  etag?: string
  binary: boolean
  tooLarge: boolean
  missingTrailingNewline: boolean
}

export interface FileWriteResult {
  size: number
  etag?: string
}

/** One bounded byte window of a PDF, carried as base64 JSON. */
export interface FileRangeResult {
  path: string
  offset: number
  length: number
  size: number
  eof: boolean
  dataB64?: string
  etag?: string
}

export interface FileStat {
  path: string
  kind: FileEntryKind
  size: number
  etag?: string
  modifiedAtMillis?: number
}

export interface FileCreateResult {
  path: string
  kind: FileEntryKind
  etag?: string
}

export interface FileRenameResult {
  from: string
  to: string
}

export interface FilePair {
  from: string
  to: string
}

export interface FileMutationEntry {
  path?: string
  from?: string
  to?: string
  ok: boolean
  skipped?: boolean
  code?: string
  detail?: string
}

export interface FileBatchResult {
  results: FileMutationEntry[]
}

export interface FileCopyPathsResult {
  paths: string[]
}

export interface FileTrashEntry {
  path: string
  kind: FileEntryKind
  restorable: boolean
  permanent?: boolean
}

export interface FileTrashResult {
  operationId?: string
  createdAtMillis?: number
  entries: FileTrashEntry[]
  results: FileMutationEntry[]
  permanentFallbackUsed?: boolean
}

export interface FileTrashOperation {
  operationId: string
  createdAtMillis: number
  entries: FileTrashEntry[]
}

export interface FileTrashListResult {
  operations: FileTrashOperation[]
}

export interface FileSearchMatch {
  path: string
  line: number
  column: number
  text: string
}

export interface FileSearchResult {
  matches: FileSearchMatch[]
  truncated: boolean
  cancelled: boolean
  scannedFiles: number
}

export interface FileReplaceEntry {
  path: string
  ok: boolean
  replacements: number
  code?: string
  detail?: string
}

export interface FileReplaceResult {
  files: number
  replacements: number
  results: FileReplaceEntry[]
  truncated?: boolean
}

/** One chunked upload session started by beginFileUpload. */
export interface FileUploadBegin {
  uploadId: string
  chunkSize: number
}

/** Final location of a completed upload. Renamed means a numeric suffix was added. */
export interface FileUploadComplete {
  path: string
  renamed: boolean
  size: number
}

/** Options for listing one directory through a workspace file source. */
export interface WorkspaceFileListOptions {
  hideIgnored?: boolean
  hideDotfiles?: boolean
  sort?: 'name' | 'type' | 'modified'
  direction?: 'asc' | 'desc'
  offset?: number
  limit?: number
  revision?: string
  signal?: AbortSignal
}

/**
 * A read-only file source for a workspace: a Bot workspace, a group room's
 * shared workspace, or a remote room member's own Bot workspace. Hosts stay
 * the confinement authority for every read and listing.
 */
export interface WorkspaceFileSource {
  /** Stable identity used for viewer keys. */
  key: string
  list: (path: string, options?: WorkspaceFileListOptions) => Promise<FileListing>
  read: (path: string, signal?: AbortSignal) => Promise<FileContent>
  previewPath: (path: string, version?: string) => string
  /** URL for inline audio/video streaming with HTTP byte ranges. */
  mediaPath?: (path: string, version?: string) => string
}
