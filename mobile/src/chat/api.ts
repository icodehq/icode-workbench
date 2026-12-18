import type { ChatStoreApi } from '@shared/chat/store'
import type {
  ChatAttachment,
  ChatHistory,
  ChatQueueState,
  ChatSubagentHistory,
  PromptResult,
} from '@shared/client/types/chat'
import type { HostClient } from '../transport/host-client'
import type { SessionSummary } from '../transport/tree'

function sessionBase(hostId: string, sessionId: string): string {
  return `/m/v1/hosts/${encodeURIComponent(hostId)}/sessions/${encodeURIComponent(sessionId)}`
}

function historyQuery(options: { before?: number; limit?: number }): string {
  const query = new URLSearchParams()
  if (options.before !== undefined) query.set('before', String(options.before))
  if (options.limit !== undefined) query.set('limit', String(options.limit))
  const text = query.toString()
  return text === '' ? '' : `?${text}`
}

/** Bind the shared chat reducer to the mobile device API. */
export function createMobileChatApi(client: HostClient): ChatStoreApi {
  return {
    prompt(hostId, sessionId, text, attachments = [], options = {}) {
      return client.request<PromptResult>(`${sessionBase(hostId, sessionId)}/prompt`, {
        method: 'POST',
        body: {
          text,
          attachments,
          ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
        },
      })
    },
    cancelTurn(hostId, sessionId, turnId) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/turns/${encodeURIComponent(turnId)}/cancel`,
        { method: 'POST' },
      )
    },
    respondPermission(hostId, sessionId, requestId, decision) {
      return client.request<{ ok: boolean }>(`${sessionBase(hostId, sessionId)}/permissions`, {
        method: 'POST',
        body: { requestId, decision },
      })
    },
    respondQuestion(hostId, sessionId, requestId, answers) {
      return client.request<{ ok: boolean }>(`${sessionBase(hostId, sessionId)}/questions`, {
        method: 'POST',
        body: { requestId, answers },
      })
    },
    getHistory(hostId, sessionId, options = {}) {
      return client.request<ChatHistory>(
        `${sessionBase(hostId, sessionId)}/chat/history${historyQuery(options)}`,
      )
    },
    getSubagentHistory(hostId, sessionId, agentId, options = {}) {
      return client.request<ChatSubagentHistory>(
        `${sessionBase(hostId, sessionId)}/chat/subagents/${encodeURIComponent(agentId)}/history${historyQuery(options)}`,
      )
    },
    stopBackgroundTask(hostId, sessionId, taskId) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/background-tasks/stop`,
        { method: 'POST', body: taskId === undefined ? {} : { taskId } },
      )
    },
    listQueue(hostId, sessionId) {
      return client.request<ChatQueueState>(`${sessionBase(hostId, sessionId)}/queue`)
    },
    updateQueued(hostId, sessionId, queueId, text) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/queue/${encodeURIComponent(queueId)}`,
        { method: 'PATCH', body: { text } },
      )
    },
    deleteQueued(hostId, sessionId, queueId) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/queue/${encodeURIComponent(queueId)}`,
        { method: 'DELETE' },
      )
    },
    steerQueued(hostId, sessionId, queueId) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/queue/${encodeURIComponent(queueId)}/steer`,
        { method: 'POST' },
      )
    },
    sendQueued(hostId, sessionId, queueId) {
      return client.request<PromptResult>(
        `${sessionBase(hostId, sessionId)}/queue/${encodeURIComponent(queueId)}/send`,
        { method: 'POST' },
      )
    },
    resumeQueue(hostId, sessionId) {
      return client.request<{ started: boolean }>(
        `${sessionBase(hostId, sessionId)}/queue/resume`,
        { method: 'POST' },
      )
    },
    steer(hostId, sessionId, text) {
      return client.request<{ ok: boolean }>(`${sessionBase(hostId, sessionId)}/steer`, {
        method: 'POST',
        body: { text },
      })
    },
    listAttachments(hostId, sessionId) {
      return client.request<{ attachments: ChatAttachment[] }>(
        `${sessionBase(hostId, sessionId)}/attachments`,
      )
    },
    uploadAttachment() {
      return Promise.reject(new Error('Use uploadSessionAttachment for mobile uploads.'))
    },
    deleteAttachment(hostId, sessionId, attachmentId) {
      return client.request<{ ok: boolean }>(
        `${sessionBase(hostId, sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
        { method: 'DELETE' },
      )
    },
  }
}

export async function fetchSession(
  client: HostClient,
  hostId: string,
  sessionId: string,
): Promise<SessionSummary> {
  const result = await client.request<{ session: SessionSummary }>(sessionBase(hostId, sessionId))
  return result.session
}

export async function markSessionRead(
  client: HostClient,
  hostId: string,
  sessionId: string,
): Promise<{ cleared: boolean }> {
  return client.request<{ cleared: boolean }>(`${sessionBase(hostId, sessionId)}/read`, {
    method: 'POST',
  })
}

export async function acknowledgeSession(
  client: HostClient,
  hostId: string,
  sessionId: string,
): Promise<SessionSummary> {
  const result = await client.request<{ session: SessionSummary }>(
    `${sessionBase(hostId, sessionId)}/acknowledge`,
    { method: 'POST' },
  )
  return result.session
}

export async function uploadSessionAttachment(
  client: HostClient,
  hostId: string,
  sessionId: string,
  input: { name: string; mime: string; base64: string },
): Promise<ChatAttachment> {
  const query = new URLSearchParams({ name: input.name })
  const result = await client.request<{ attachment: ChatAttachment }>(
    `${sessionBase(hostId, sessionId)}/attachments?${query.toString()}`,
    {
      method: 'POST',
      bodyBase64: input.base64,
      contentType: input.mime,
      timeoutMs: 60000,
    },
  )
  return result.attachment
}

export async function deleteSessionAttachment(
  client: HostClient,
  hostId: string,
  sessionId: string,
  attachmentId: string,
): Promise<void> {
  await client.request<{ ok: boolean }>(
    `${sessionBase(hostId, sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { method: 'DELETE' },
  )
}

export async function previewSessionAttachment(
  client: HostClient,
  hostId: string,
  sessionId: string,
  attachmentId: string,
): Promise<{ mime: string; base64: string }> {
  return client.requestBase64(
    `${sessionBase(hostId, sessionId)}/attachments/${encodeURIComponent(attachmentId)}/preview`,
  )
}

export interface SessionCommand {
  name: string
  description?: string
  kind?: string
  argumentHint?: string
}

export async function fetchSessionCommands(
  client: HostClient,
  hostId: string,
  sessionId: string,
): Promise<SessionCommand[]> {
  const result = await client.request<{ commands?: SessionCommand[] }>(
    `${sessionBase(hostId, sessionId)}/commands`,
  )
  return result.commands ?? []
}

export async function fetchWorktreeFileIndex(
  client: HostClient,
  hostId: string,
  worktreeId: string,
  query = '',
  limit = 40,
): Promise<string[]> {
  const params = new URLSearchParams()
  if (query !== '') params.set('q', query)
  if (limit > 0) params.set('limit', String(limit))
  const suffix = params.toString()
  const result = await client.request<{ paths?: string[] }>(
    `/m/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file-index${suffix ? `?${suffix}` : ''}`,
  )
  return result.paths ?? []
}

interface WorktreeGitStatusCounts {
  staged?: unknown[] | null
  unstaged?: unknown[] | null
  untracked?: unknown[] | null
  conflicted?: unknown[] | null
}

export async function fetchWorktreeChangeCount(
  client: HostClient,
  hostId: string,
  worktreeId: string,
): Promise<number> {
  const status = await client.request<WorktreeGitStatusCounts>(
    `/m/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/git/status`,
    { method: 'POST', body: { includeStats: false } },
  )
  return (status.staged?.length ?? 0)
    + (status.unstaged?.length ?? 0)
    + (status.untracked?.length ?? 0)
    + (status.conflicted?.length ?? 0)
}
