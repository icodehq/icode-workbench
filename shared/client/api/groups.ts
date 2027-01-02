import type {
  BotGroup,
  BotGroupCreateInput,
  BotGroupFileIndex,
  BotGroupItems,
  BotGroupRespondInput,
  BotGroupSummary,
  BotGroupTranscriptPage,
  BotGroupTurnRowsResult,
  BotGroupUpdateInput,
  BotGroupUploadedAttachment,
} from '../types/group'
import type { FileContent, FileListing, WorkspaceFileListOptions, WorkspaceFileSource } from '../types/files'
import { apiPath } from './base'
import { request } from './client'

function groupPath(groupId: string, suffix = ''): string {
  return `/v1/groups/${encodeURIComponent(groupId)}${suffix}`
}

export function listBotGroups(hostId: string): Promise<{ groups: BotGroupSummary[] }> {
  return request<{ groups: BotGroupSummary[] }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/groups`,
  )
}

export function createBotGroup(
  hostId: string,
  input: BotGroupCreateInput,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/groups`,
    { method: 'POST', body: input },
  )
}

export function getBotGroup(
  groupId: string,
  options: { shell?: boolean; signal?: AbortSignal } = {},
): Promise<{ group: BotGroup }> {
  const query = options.shell === true ? '?shell=1' : ''
  return request<{ group: BotGroup }>(groupPath(groupId, query), { signal: options.signal })
}

/** One seq-cursor page of older posts (newest first selection, ascending result). */
export function getBotGroupTranscript(
  groupId: string,
  options: { beforeSequence?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<BotGroupTranscriptPage> {
  const query = new URLSearchParams()
  if (options.beforeSequence !== undefined && options.beforeSequence > 0) {
    query.set('beforeSequence', String(options.beforeSequence))
  }
  if (options.limit !== undefined && options.limit > 0) {
    query.set('limit', String(options.limit))
  }
  const suffix = query.toString()
  return request<BotGroupTranscriptPage>(
    groupPath(groupId, suffix === '' ? '/transcript' : `/transcript?${suffix}`),
    { signal: options.signal },
  )
}

/** Lazily loads one turn's frozen journal rows. */
export function getBotGroupTurnRows(
  groupId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<BotGroupTurnRowsResult> {
  return request<BotGroupTurnRowsResult>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/rows`),
    { signal },
  )
}

/** Paginated room file attribution index (replaces files in the room shell). */
export function getBotGroupFileIndex(
  groupId: string,
  options: { offset?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<BotGroupFileIndex> {
  const query = new URLSearchParams()
  if (options.offset !== undefined && options.offset > 0) query.set('offset', String(options.offset))
  if (options.limit !== undefined && options.limit > 0) query.set('limit', String(options.limit))
  const suffix = query.toString()
  return request<BotGroupFileIndex>(
    groupPath(groupId, suffix === '' ? '/file-index' : `/file-index?${suffix}`),
    { signal: options.signal },
  )
}

/** Room-wide workers and recent turns for the Items panel. */
export function getBotGroupItems(
  groupId: string,
  options: { memberId?: string | null; signal?: AbortSignal } = {},
): Promise<BotGroupItems> {
  const query = new URLSearchParams()
  if (options.memberId !== undefined && options.memberId !== null && options.memberId !== '') {
    query.set('memberId', options.memberId)
  }
  const suffix = query.toString()
  return request<BotGroupItems>(
    groupPath(groupId, suffix === '' ? '/items' : `/items?${suffix}`),
    { signal: options.signal },
  )
}

export function updateBotGroup(
  groupId: string,
  input: BotGroupUpdateInput,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(groupPath(groupId), { method: 'PATCH', body: input })
}

export function updateBotGroupWithRevision(
  groupId: string,
  input: BotGroupUpdateInput & { expectedRevision?: number },
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(groupPath(groupId), { method: 'PATCH', body: input })
}

export function renameBotGroup(groupId: string, name: string): Promise<{ group: BotGroup }> {
  return updateBotGroup(groupId, { name })
}

export function deleteBotGroup(groupId: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(groupPath(groupId), { method: 'DELETE' })
}

export function stopBotGroup(groupId: string, memberId?: string): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, '/stop'),
    { method: 'POST', body: memberId === undefined ? {} : { memberId } },
  )
}

export function resumeBotGroupQueue(groupId: string, memberId?: string): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, '/queue/resume'),
    { method: 'POST', body: memberId === undefined ? {} : { memberId } },
  )
}

export function steerBotGroupTurn(groupId: string, turnId: string): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/steer`),
    { method: 'POST', body: {} },
  )
}

export function sendBotGroupTurnNow(groupId: string, turnId: string): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/send-now`),
    { method: 'POST', body: {} },
  )
}

export function updateBotGroupQueuedTurn(
  groupId: string,
  turnId: string,
  text: string,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/queue`),
    { method: 'PATCH', body: { text } },
  )
}

export function deleteBotGroupQueuedTurn(groupId: string, turnId: string): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/queue`),
    { method: 'DELETE' },
  )
}

export function createBotGroupPost(
  groupId: string,
  text: string,
  attachmentIds: string[] = [],
): Promise<{ group: BotGroup }> {
  const body: { text: string; attachments?: string[] } = { text }
  if (attachmentIds.length > 0) body.attachments = attachmentIds
  return request<{ group: BotGroup }>(groupPath(groupId, '/posts'), {
    method: 'POST',
    body,
  })
}

export function uploadGroupAttachment(
  groupId: string,
  file: File,
): Promise<{ attachment: BotGroupUploadedAttachment }> {
  const query = new URLSearchParams({ name: file.name || 'image' })
  return request<{ attachment: BotGroupUploadedAttachment }>(
    groupPath(groupId, `/attachments?${query.toString()}`),
    {
      method: 'POST',
      rawBody: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    },
  )
}

export function deleteGroupAttachment(
  groupId: string,
  attachmentId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    groupPath(groupId, `/attachments/${encodeURIComponent(attachmentId)}`),
    { method: 'DELETE' },
  )
}

export function retryBotGroupTurn(
  groupId: string,
  turnId: string,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/turns/${encodeURIComponent(turnId)}/retry`),
    { method: 'POST', body: {} },
  )
}

export function addBotGroupMember(
  groupId: string,
  hostId: string,
  botId: string,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(groupPath(groupId, '/members'), {
    method: 'POST',
    body: { hostId, botId },
  })
}

export function removeBotGroupMember(
  groupId: string,
  memberId: string,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/members/${encodeURIComponent(memberId)}`),
    { method: 'DELETE' },
  )
}

export function respondBotGroupRequest(
  groupId: string,
  requestId: string,
  input: BotGroupRespondInput,
): Promise<{ group: BotGroup }> {
  return request<{ group: BotGroup }>(
    groupPath(groupId, `/requests/${encodeURIComponent(requestId)}/respond`),
    { method: 'POST', body: input },
  )
}

function groupFileQuery(path: string, options: WorkspaceFileListOptions = {}): string {
  const query = new URLSearchParams()
  if (path.length > 0) query.set('path', path)
  if (options.hideIgnored === true) query.set('hideIgnored', 'true')
  if (options.hideDotfiles === true) query.set('hideDotfiles', 'true')
  if (options.sort !== undefined) query.set('sort', options.sort)
  if (options.direction !== undefined) query.set('direction', options.direction)
  if (options.offset !== undefined && options.offset > 0) query.set('offset', String(options.offset))
  if (options.limit !== undefined && options.limit > 0) query.set('limit', String(options.limit))
  if (options.revision !== undefined && options.revision !== '') query.set('revision', options.revision)
  const suffix = query.toString()
  return suffix ? `?${suffix}` : ''
}

export function listBotGroupFiles(
  groupId: string,
  path: string,
  options: WorkspaceFileListOptions = {},
): Promise<FileListing> {
  return request<FileListing>(
    groupPath(groupId, `/files${groupFileQuery(path, options)}`),
    { signal: options.signal },
  )
}

export function readBotGroupFile(
  groupId: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileContent> {
  return request<FileContent>(groupPath(groupId, `/file${groupFileQuery(path)}`), { signal })
}

export function botGroupImagePreviewPath(
  groupId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(`/v1/groups/${encodeURIComponent(groupId)}/file/preview?${query.toString()}`)
}

export function listBotGroupMemberFiles(
  groupId: string,
  memberId: string,
  path: string,
  options: WorkspaceFileListOptions = {},
): Promise<FileListing> {
  return request<FileListing>(
    groupPath(groupId, `/members/${encodeURIComponent(memberId)}/files${groupFileQuery(path, options)}`),
    { signal: options.signal },
  )
}

export function readBotGroupMemberFile(
  groupId: string,
  memberId: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileContent> {
  return request<FileContent>(
    groupPath(groupId, `/members/${encodeURIComponent(memberId)}/file${groupFileQuery(path)}`),
    { signal },
  )
}

export function botGroupMemberImagePreviewPath(
  groupId: string,
  memberId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}/file/preview?${query.toString()}`,
  )
}

/** URL for inline audio/video playback from the room's shared workspace. */
export function botGroupFileMediaPath(
  groupId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(`/v1/groups/${encodeURIComponent(groupId)}/file/media?${query.toString()}`)
}

/** URL for inline audio/video playback from one member's Bot workspace. */
export function botGroupMemberFileMediaPath(
  groupId: string,
  memberId: string,
  path: string,
  version?: string,
): string {
  const query = new URLSearchParams({ path })
  if (version !== undefined && version !== '') query.set('v', version)
  return apiPath(
    `/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}/file/media?${query.toString()}`,
  )
}

/** A WorkspaceFileSource for the room's shared workspace on its host. */
export function createGroupFileSource(groupId: string): WorkspaceFileSource {
  return {
    key: `group:${groupId}`,
    list: (path, options = {}) => listBotGroupFiles(groupId, path, options),
    read: (path, signal) => readBotGroupFile(groupId, path, signal),
    previewPath: (path, version) => botGroupImagePreviewPath(groupId, path, version),
    mediaPath: (path, version) => botGroupFileMediaPath(groupId, path, version),
  }
}

/** A WorkspaceFileSource for one remote member's own Bot workspace. */
export function createGroupMemberFileSource(
  groupId: string,
  memberId: string,
): WorkspaceFileSource {
  return {
    key: `group-member:${groupId}:${memberId}`,
    list: (path, options = {}) => listBotGroupMemberFiles(groupId, memberId, path, options),
    read: (path, signal) => readBotGroupMemberFile(groupId, memberId, path, signal),
    previewPath: (path, version) => botGroupMemberImagePreviewPath(groupId, memberId, path, version),
    mediaPath: (path, version) => botGroupMemberFileMediaPath(groupId, memberId, path, version),
  }
}
