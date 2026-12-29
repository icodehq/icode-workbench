import { apiPath } from './base'
import { request } from './client'
import type { FileContent, FileListing, WorkspaceFileListOptions, WorkspaceFileSource } from '../types/files'

export type ListBotFilesOptions = WorkspaceFileListOptions

function botFilesPath(
  hostId: string,
  botId: string,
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
  return `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/${kind}${suffix ? `?${suffix}` : ''}`
}

/** List one page of a directory inside a Bot's workspace. Paths are workspace-relative. */
export function listBotFiles(
  hostId: string,
  botId: string,
  path: string,
  options: ListBotFilesOptions = {},
): Promise<FileListing> {
  const extra = new URLSearchParams()
  if (options.hideIgnored === true) extra.set('hideIgnored', 'true')
  if (options.hideDotfiles === true) extra.set('hideDotfiles', 'true')
  if (options.sort !== undefined) extra.set('sort', options.sort)
  if (options.direction !== undefined) extra.set('direction', options.direction)
  if (options.offset !== undefined && options.offset > 0) extra.set('offset', String(options.offset))
  if (options.limit !== undefined && options.limit > 0) extra.set('limit', String(options.limit))
  if (options.revision !== undefined && options.revision !== '') extra.set('revision', options.revision)
  return request<FileListing>(botFilesPath(hostId, botId, 'files', path, extra), {
    signal: options.signal,
  })
}

/** Read one regular file inside a Bot's workspace. Paths are workspace-relative. */
export function readBotFile(
  hostId: string,
  botId: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileContent> {
  return request<FileContent>(botFilesPath(hostId, botId, 'file', path), { signal })
}

/** URL for a raw raster image preview inside a Bot's workspace; consumed by <img src>. */
export function botImagePreviewPath(
  hostId: string,
  botId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/file/preview?${query.toString()}`,
  )
}

/** URL for inline audio/video playback inside a Bot's workspace. */
export function botFileMediaPath(
  hostId: string,
  botId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/file/media?${query.toString()}`,
  )
}

/** A WorkspaceFileSource backed by the Bot workspace file routes. */
export function createBotFileSource(hostId: string, botId: string): WorkspaceFileSource {
  return {
    key: `bot:${hostId}:${botId}`,
    list: (path, options = {}) => listBotFiles(hostId, botId, path, options),
    read: (path, signal) => readBotFile(hostId, botId, path, signal),
    previewPath: (path, version) => botImagePreviewPath(hostId, botId, path, version),
    mediaPath: (path, version) => botFileMediaPath(hostId, botId, path, version),
  }
}
