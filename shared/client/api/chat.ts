import { apiPath } from './base'
import { request } from './client'
import type {
  ChatAttachment,
  ChatCommand,
  ChatHistory,
  ChatQueueState,
  ChatSubagentHistory,
  PromptResult,
} from '../types/chat'
import type { SessionLaunchResult } from './sessions'

export function promptSession(
  hostId: string,
  sessionId: string,
  text: string,
  attachments: string[] = [],
  options: { delivery?: 'queue-if-active' } = {},
): Promise<PromptResult> {
  return request<PromptResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/prompt`,
    { method: 'POST', body: { text, attachments, delivery: options.delivery } },
  )
}

export function cancelChatTurn(
  hostId: string,
  sessionId: string,
  turnId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/cancel`,
    { method: 'POST' },
  )
}

export function respondChatPermission(
  hostId: string,
  sessionId: string,
  requestId: string,
  decision: 'allow' | 'always' | 'deny',
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/permissions`,
    { method: 'POST', body: { requestId, decision } },
  )
}

export function respondChatQuestion(
  hostId: string,
  sessionId: string,
  requestId: string,
  answers: string[],
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/questions`,
    { method: 'POST', body: { requestId, answers } },
  )
}

export function getChatHistory(
  hostId: string,
  sessionId: string,
  options: { before?: number; limit?: number } = {},
): Promise<ChatHistory> {
  const query = new URLSearchParams()
  if (options.before !== undefined) query.set('before', String(options.before))
  if (options.limit !== undefined) query.set('limit', String(options.limit))
  const suffix = query.toString() === '' ? '' : `?${query.toString()}`
  return request<ChatHistory>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/chat/history${suffix}`,
  )
}

export function getSubagentChatHistory(
  hostId: string,
  sessionId: string,
  agentId: string,
  options: { before?: number; limit?: number } = {},
): Promise<ChatSubagentHistory> {
  const query = new URLSearchParams()
  if (options.before !== undefined) query.set('before', String(options.before))
  if (options.limit !== undefined) query.set('limit', String(options.limit))
  const suffix = query.toString() === '' ? '' : `?${query.toString()}`
  return request<ChatSubagentHistory>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/chat/subagents/${encodeURIComponent(agentId)}/history${suffix}`,
  )
}

export function stopBackgroundTask(
  hostId: string,
  sessionId: string,
  taskId?: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/background-tasks/stop`,
    { method: 'POST', body: taskId === undefined ? {} : { taskId } },
  )
}

export function listChatQueue(
  hostId: string,
  sessionId: string,
): Promise<ChatQueueState> {
  return request<ChatQueueState>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue`,
  )
}

export function queueChatPrompt(
  hostId: string,
  sessionId: string,
  text: string,
  attachments: string[] = [],
): Promise<{ queueId: string }> {
  return request<{ queueId: string }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue`,
    { method: 'POST', body: { text, attachments } },
  )
}

export function updateQueuedChatPrompt(
  hostId: string,
  sessionId: string,
  queueId: string,
  text: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
    { method: 'PATCH', body: { text } },
  )
}

export function deleteQueuedChatPrompt(
  hostId: string,
  sessionId: string,
  queueId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
    { method: 'DELETE' },
  )
}

export function steerQueuedChatPrompt(
  hostId: string,
  sessionId: string,
  queueId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}/steer`,
    { method: 'POST' },
  )
}

/** Start one waiting prompt as its own turn now. */
export function sendQueuedChatPrompt(
  hostId: string,
  sessionId: string,
  queueId: string,
): Promise<PromptResult> {
  return request<PromptResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}/send`,
    { method: 'POST' },
  )
}

/** Lift a paused queue and dispatch its head when the session is idle. */
export function resumeChatQueue(
  hostId: string,
  sessionId: string,
): Promise<{ started: boolean }> {
  return request<{ started: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/queue/resume`,
    { method: 'POST' },
  )
}

export function steerChat(
  hostId: string,
  sessionId: string,
  text: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/steer`,
    { method: 'POST', body: { text } },
  )
}

export function listChatAttachments(
  hostId: string,
  sessionId: string,
): Promise<{ attachments: ChatAttachment[] }> {
  return request<{ attachments: ChatAttachment[] }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/attachments`,
  )
}

export function uploadChatAttachment(
  hostId: string,
  sessionId: string,
  file: File,
): Promise<{ attachment: ChatAttachment }> {
  const query = new URLSearchParams({ name: file.name || 'attachment' })
  return request<{ attachment: ChatAttachment }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/attachments?${query.toString()}`,
    {
      method: 'POST',
      rawBody: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    },
  )
}

/** URL for a staged attachment thumbnail. It is consumed by <img src>, not request(). */
export function chatAttachmentPreviewPath(
  hostId: string,
  sessionId: string,
  attachmentId: string,
): string {
  return apiPath(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}/preview`,
  )
}

export interface StagedChatFile {
  path: string
  name: string
  size: number
}

/** Copy a picked file into the worktree's ignored drop folder so the agent can read it via @path. */
export function stageChatFile(
  hostId: string,
  sessionId: string,
  file: File,
): Promise<StagedChatFile> {
  const query = new URLSearchParams({ name: file.name || 'file' })
  return request<StagedChatFile>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/staged-files?${query.toString()}`,
    {
      method: 'POST',
      rawBody: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    },
  )
}

export function deleteChatAttachment(
  hostId: string,
  sessionId: string,
  attachmentId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { method: 'DELETE' },
  )
}

export function listChatCommands(
  hostId: string,
  sessionId: string,
): Promise<{ commands: ChatCommand[] }> {
  return request<{ commands: ChatCommand[] }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/commands`,
  )
}

/** Reopen this chat's provider conversation in a terminal session. */
export function handoffChatToTerminal(
  hostId: string,
  sessionId: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}/handoff/terminal`,
    { method: 'POST' },
  )
}
