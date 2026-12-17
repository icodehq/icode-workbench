import { apiPath } from './base'
import { request } from './client'
import { MAX_FILE_RANGE_BYTES, createFileRangeReader } from '../file-range'
import type {
  FileBatchResult,
  FileContent,
  FileCopyPathsResult,
  FileCreateResult,
  FileEntryKind,
  FileListing,
  FilePair,
  FileRangeResult,
  FileRenameResult,
  FileReplaceResult,
  FileSearchResult,
  FileStat,
  FileTrashListResult,
  FileTrashResult,
  FileUploadBegin,
  FileUploadComplete,
  FileWriteResult,
  HtmlPreviewGrant,
} from '../types/files'

function filesPath(
  hostId: string,
  worktreeId: string,
  kind: 'files' | 'file',
  path: string,
  extra?: URLSearchParams,
): string {
  const query = new URLSearchParams()
  if (path.length > 0) query.set('path', path)
  if (extra !== undefined) {
    for (const [key, value] of extra) query.set(key, value)
  }
  const suffix = query.toString()
  return `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/${kind}${suffix ? `?${suffix}` : ''}`
}

function fileActionPath(hostId: string, worktreeId: string, action: string): string {
  return `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/files/${action}`
}

/** URL for a raw image preview. It is consumed by <img src>, not request(). */
export function imagePreviewPath(
  hostId: string,
  worktreeId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/preview?${query.toString()}`,
  )
}

function htmlPreviewGrantPath(hostId: string, worktreeId: string): string {
  return `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/html-preview-grant`
}

/** Mint a short-lived read-only grant for one HTML document's preview. */
export function createHtmlPreviewGrant(
  hostId: string,
  worktreeId: string,
  path: string,
  signal?: AbortSignal,
): Promise<HtmlPreviewGrant> {
  return request<HtmlPreviewGrant>(htmlPreviewGrantPath(hostId, worktreeId), {
    method: 'POST',
    body: { path },
    signal,
  })
}

/** Revoke an HTML preview grant when its preview pane closes or reloads. */
export function revokeHtmlPreviewGrant(
  hostId: string,
  worktreeId: string,
  grantId: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `${htmlPreviewGrantPath(hostId, worktreeId)}/${encodeURIComponent(grantId)}`,
    { method: 'DELETE', signal },
  )
}

/** Verify a preview URL before mounting the sandboxed frame. HEAD has no body. */
export async function probeHtmlPreview(
  grantUrl: string,
  signal?: AbortSignal,
): Promise<void> {
  await request<unknown>(grantUrl, { method: 'HEAD', signal, skipAuthEvent: true })
}

function htmlPreviewGrantActionPath(
  hostId: string,
  worktreeId: string,
  grantId: string,
  action: 'requests' | 'directories',
): string {
  return `${htmlPreviewGrantPath(hostId, worktreeId)}/${encodeURIComponent(grantId)}/${action}`
}

/** Folders the preview tried to read outside its current grant roots. */
export function listHtmlPreviewDirectories(
  hostId: string,
  worktreeId: string,
  grantId: string,
  signal?: AbortSignal,
): Promise<{ directories: string[] }> {
  return request<{ directories: string[] }>(
    htmlPreviewGrantActionPath(hostId, worktreeId, grantId, 'requests'),
    { signal, skipAuthEvent: true },
  )
}

/** Let one preview grant read an explicitly approved folder. */
export function authorizeHtmlPreviewDirectory(
  hostId: string,
  worktreeId: string,
  grantId: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    htmlPreviewGrantActionPath(hostId, worktreeId, grantId, 'directories'),
    { method: 'POST', body: { path }, signal },
  )
}

/** Resolve a preview grant URL through the app base path and add a reload key. */
export function htmlPreviewSrc(grantUrl: string, version?: string): string {
  const resolved = apiPath(grantUrl)
  if (version === undefined || version === '') return resolved
  const separator = resolved.includes('?') ? '&' : '?'
  return `${resolved}${separator}v=${encodeURIComponent(version)}`
}

/** URL for an inline audio/video preview. It is consumed by <audio>/<video>. */
export function mediaPreviewPath(
  hostId: string,
  worktreeId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/media?${query.toString()}`,
  )
}

export interface ListFilesOptions {
  /** Hide entries matched by user patterns or .gitignore. */
  hideIgnored?: boolean
  /** Hide entries whose name starts with a dot. */
  hideDotfiles?: boolean
  sort?: 'name' | 'type' | 'modified'
  direction?: 'asc' | 'desc'
  offset?: number
  limit?: number
  revision?: string
  signal?: AbortSignal
}

export function listFiles(
  hostId: string,
  worktreeId: string,
  path: string,
  options: ListFilesOptions = {},
): Promise<FileListing> {
  const extra = new URLSearchParams()
  if (options.hideIgnored === true) extra.set('hideIgnored', 'true')
  if (options.hideDotfiles === true) extra.set('hideDotfiles', 'true')
  if (options.sort !== undefined) extra.set('sort', options.sort)
  if (options.direction !== undefined) extra.set('direction', options.direction)
  if (options.offset !== undefined && options.offset > 0) extra.set('offset', String(options.offset))
  if (options.limit !== undefined && options.limit > 0) extra.set('limit', String(options.limit))
  if (options.revision !== undefined && options.revision !== '') extra.set('revision', options.revision)
  return request<FileListing>(filesPath(hostId, worktreeId, 'files', path, extra), {
    signal: options.signal,
  })
}

export interface FileIndexResult {
  paths: string[]
  truncated: boolean
  builtAt: number
  /** Total matches before Limit when the host filtered the query. */
  total?: number
  /** True when the recursive index hit its crawl budget. */
  indexTruncated?: boolean
  /** True when the host already applied query/scope filtering. */
  filtered?: boolean
  /** Opaque snapshot token; absent from older hosts. */
  revision?: string
}

/** One bounded recursive file index for a worktree, shared by quick open, @, and the Files filter. */
export interface FileIndexOptions {
  hideIgnored?: boolean
  hideDotfiles?: boolean
  /** Host-side filter query; returns only matching paths. */
  query?: string
  scope?: string
  limit?: number
  /** Revalidate the index from disk (manual refresh). */
  force?: boolean
  signal?: AbortSignal
}

export function getFileIndex(
  hostId: string,
  worktreeId: string,
  options: FileIndexOptions = {},
): Promise<FileIndexResult> {
  const query = new URLSearchParams()
  if (options.hideIgnored === true) query.set('hideIgnored', 'true')
  if (options.hideDotfiles === true) query.set('hideDotfiles', 'true')
  if (options.query !== undefined && options.query.trim() !== '') query.set('q', options.query.trim())
  if (options.scope !== undefined && options.scope !== '') query.set('scope', options.scope)
  if (options.limit !== undefined && options.limit > 0) query.set('limit', String(options.limit))
  if (options.force === true) query.set('force', 'true')
  const suffix = query.toString()
  return request<FileIndexResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file-index${suffix ? `?${suffix}` : ''}`,
    { signal: options.signal },
  )
}

export function readFile(
  hostId: string,
  worktreeId: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileContent> {
  return request<FileContent>(filesPath(hostId, worktreeId, 'file', path), { signal })
}

/** Read one bounded preview byte window (PDF or Office). */
export function readFileRange(
  hostId: string,
  worktreeId: string,
  path: string,
  offset: number,
  length: number,
  signal?: AbortSignal,
): Promise<FileRangeResult> {
  const query = new URLSearchParams({
    path,
    offset: String(offset),
    length: String(length),
  })
  return request<FileRangeResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/range?${query.toString()}`,
    { signal },
  )
}

export interface ReadWholeFileOptions {
  /** Full file size from the mounted stat. */
  size: number
  /** ETag from the mounted stat; every range must match it. */
  etag: string
  signal?: AbortSignal
  onProgress?: (read: number, total: number) => void
}

/**
 * Assemble a whole preview file through bounded range reads. Office renderers
 * need the complete archive, but the wire contract stays the 4 MiB range API.
 */
export async function readWholeFile(
  hostId: string,
  worktreeId: string,
  path: string,
  options: ReadWholeFileOptions,
): Promise<Uint8Array> {
  if (options.size <= 0) return new Uint8Array(0)
  const controller = options.signal === undefined ? new AbortController() : null
  const signal = options.signal ?? controller!.signal
  const reader = createFileRangeReader({
    size: options.size,
    etag: options.etag,
    fetchRange: (offset, length, rangeSignal) =>
      readFileRange(hostId, worktreeId, path, offset, length, rangeSignal),
    chunkSize: MAX_FILE_RANGE_BYTES,
    onProgress: options.onProgress,
  })
  return reader(0, options.size, signal)
}

/** Raw download URL; the browser streams it as an attachment. */
export function fileDownloadPath(
  hostId: string,
  worktreeId: string,
  path: string,
): string {
  const query = new URLSearchParams({ path })
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/download?${query.toString()}`,
  )
}

export interface WriteFileInput {
  path: string
  data: string
  /** undefined overwrites, null creates only, a string requires an ETag match. */
  expectedEtag?: string | null
}

export function writeFile(
  hostId: string,
  worktreeId: string,
  input: WriteFileInput,
  signal?: AbortSignal,
): Promise<FileWriteResult> {
  const body: Record<string, unknown> = { path: input.path, data: input.data }
  if (input.expectedEtag === null) {
    body.precondition = 'create'
  } else if (typeof input.expectedEtag === 'string') {
    body.precondition = 'match'
    body.expectedEtag = input.expectedEtag
  }
  return request<FileWriteResult>(fileActionPath(hostId, worktreeId, 'write'), {
    method: 'POST',
    body,
    signal,
  })
}

export function statFile(
  hostId: string,
  worktreeId: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileStat> {
  return request<FileStat>(fileActionPath(hostId, worktreeId, 'stat'), {
    method: 'POST',
    body: { path },
    signal,
  })
}

export function createFile(
  hostId: string,
  worktreeId: string,
  path: string,
  kind: FileEntryKind,
  signal?: AbortSignal,
): Promise<FileCreateResult> {
  return request<FileCreateResult>(fileActionPath(hostId, worktreeId, 'create'), {
    method: 'POST',
    body: { path, kind },
    signal,
  })
}

export function renameFile(
  hostId: string,
  worktreeId: string,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<FileRenameResult> {
  return request<FileRenameResult>(fileActionPath(hostId, worktreeId, 'rename'), {
    method: 'POST',
    body: { from, to },
    signal,
  })
}

function transferFiles(
  action: 'move' | 'copy',
  hostId: string,
  worktreeId: string,
  items: FilePair[],
  signal?: AbortSignal,
): Promise<FileBatchResult> {
  return request<FileBatchResult>(fileActionPath(hostId, worktreeId, action), {
    method: 'POST',
    body: { items },
    signal,
  })
}

export function moveFiles(
  hostId: string,
  worktreeId: string,
  items: FilePair[],
  signal?: AbortSignal,
): Promise<FileBatchResult> {
  return transferFiles('move', hostId, worktreeId, items, signal)
}

export function copyFiles(
  hostId: string,
  worktreeId: string,
  items: FilePair[],
  signal?: AbortSignal,
): Promise<FileBatchResult> {
  return transferFiles('copy', hostId, worktreeId, items, signal)
}

export function removeFiles(
  hostId: string,
  worktreeId: string,
  paths: string[],
  missingOK = false,
  signal?: AbortSignal,
): Promise<FileBatchResult> {
  return request<FileBatchResult>(fileActionPath(hostId, worktreeId, 'remove'), {
    method: 'POST',
    body: { paths, missingOk: missingOK },
    signal,
  })
}

export function copyFilePaths(
  hostId: string,
  worktreeId: string,
  paths: string[],
  format: 'absolute' | 'relative',
  signal?: AbortSignal,
): Promise<FileCopyPathsResult> {
  return request<FileCopyPathsResult>(fileActionPath(hostId, worktreeId, 'copyPaths'), {
    method: 'POST',
    body: { paths, format },
    signal,
  })
}

export function trashFiles(
  hostId: string,
  worktreeId: string,
  paths: string[],
  allowPermanentFallback = false,
  signal?: AbortSignal,
): Promise<FileTrashResult> {
  return request<FileTrashResult>(fileActionPath(hostId, worktreeId, 'trash'), {
    method: 'POST',
    body: { paths, allowPermanentFallback },
    signal,
  })
}

export function restoreTrash(
  hostId: string,
  worktreeId: string,
  operationId: string,
  signal?: AbortSignal,
): Promise<{ results: FileBatchResult['results'] }> {
  return request<{ results: FileBatchResult['results'] }>(
    fileActionPath(hostId, worktreeId, 'trash/restore'),
    { method: 'POST', body: { operationId }, signal },
  )
}

export function listTrash(
  hostId: string,
  worktreeId: string,
  signal?: AbortSignal,
): Promise<FileTrashListResult> {
  return request<FileTrashListResult>(fileActionPath(hostId, worktreeId, 'trash'), { signal })
}

export interface FileSearchInput {
  searchId: string
  query: string
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  include?: string[]
  exclude?: string[]
  limit?: number
  maxFiles?: number
}

export function searchFiles(
  hostId: string,
  worktreeId: string,
  input: FileSearchInput,
  signal?: AbortSignal,
): Promise<FileSearchResult> {
  return request<FileSearchResult>(fileActionPath(hostId, worktreeId, 'search'), {
    method: 'POST',
    body: input,
    signal,
  })
}

export function cancelFileSearch(
  hostId: string,
  worktreeId: string,
  searchId: string,
): Promise<{ cancelled: boolean }> {
  return request<{ cancelled: boolean }>(fileActionPath(hostId, worktreeId, 'search/cancel'), {
    method: 'POST',
    body: { searchId },
  })
}

export interface FileReplaceInput {
  query: string
  replacement: string
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  paths?: string[]
  limit?: number
}

export function replaceFiles(
  hostId: string,
  worktreeId: string,
  input: FileReplaceInput,
  signal?: AbortSignal,
): Promise<FileReplaceResult> {
  return request<FileReplaceResult>(fileActionPath(hostId, worktreeId, 'replace'), {
    method: 'POST',
    body: input,
    signal,
  })
}

/** Start one chunked upload into an existing worktree-relative directory. */
export function beginFileUpload(
  hostId: string,
  worktreeId: string,
  input: { directory: string; name: string; size: number },
  signal?: AbortSignal,
): Promise<FileUploadBegin> {
  return request<FileUploadBegin>(fileActionPath(hostId, worktreeId, 'uploads'), {
    method: 'POST',
    body: input,
    signal,
  })
}

function fileUploadPath(
  hostId: string,
  worktreeId: string,
  uploadId: string,
  action?: 'chunks' | 'complete',
): string {
  const base = `${fileActionPath(hostId, worktreeId, 'uploads')}/${encodeURIComponent(uploadId)}`
  return action === undefined ? base : `${base}/${action}`
}

/** Upload one raw chunk at a byte offset. Retries are idempotent server-side. */
export function uploadFileChunk(
  hostId: string,
  worktreeId: string,
  uploadId: string,
  offset: number,
  chunk: Blob,
  signal?: AbortSignal,
): Promise<{ received: number }> {
  return request<{ received: number }>(
    `${fileUploadPath(hostId, worktreeId, uploadId, 'chunks')}?offset=${String(offset)}`,
    {
      method: 'PUT',
      rawBody: chunk,
      headers: { 'Content-Type': 'application/octet-stream' },
      signal,
    },
  )
}

/** Finish one upload. The host picks a non-conflicting name and moves it in. */
export function completeFileUpload(
  hostId: string,
  worktreeId: string,
  uploadId: string,
  signal?: AbortSignal,
): Promise<FileUploadComplete> {
  return request<FileUploadComplete>(
    fileUploadPath(hostId, worktreeId, uploadId, 'complete'),
    { method: 'POST', signal },
  )
}

/** Discard one pending upload and its staged bytes. */
export function abortFileUpload(
  hostId: string,
  worktreeId: string,
  uploadId: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    fileUploadPath(hostId, worktreeId, uploadId),
    { method: 'DELETE', signal },
  )
}
