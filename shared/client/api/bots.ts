import { request } from './client'
import type { Session } from '../types/session'
import type { Bot, BotAuditEntry, BotCreateInput, BotList, BotUpdateInput } from '../types/bot'
import type { SessionLaunchResult } from './sessions'

export function listBots(hostId: string): Promise<BotList> {
  return request<BotList>(`/v1/hosts/${encodeURIComponent(hostId)}/bots`)
}

export function getBot(hostId: string, botId: string): Promise<{ bot: Bot }> {
  return request<{ bot: Bot }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}`,
  )
}

export function createBot(hostId: string, input: BotCreateInput): Promise<{ bot: Bot }> {
  return request<{ bot: Bot }>(`/v1/hosts/${encodeURIComponent(hostId)}/bots`, {
    method: 'POST',
    body: input,
  })
}

export interface BotUpdateResponse {
  bot: Bot
  /** Set only when a confirmed harness switch replaced active chats with a new Home chat. */
  session?: Session
}

export function updateBot(
  hostId: string,
  botId: string,
  input: BotUpdateInput,
): Promise<BotUpdateResponse> {
  return request<BotUpdateResponse>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}`,
    { method: 'PATCH', body: input },
  )
}

export function deleteBot(
  hostId: string,
  botId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}`,
    { method: 'DELETE' },
  )
}

export function listBotChats(
  hostId: string,
  botId: string,
): Promise<{ sessions: Session[]; truncated: boolean }> {
  return request<{ sessions: Session[]; truncated: boolean }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/chats`,
  )
}

export function ensureBotHomeChat(
  hostId: string,
  botId: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/chats/home`,
    { method: 'POST' },
  )
}

export function startFreshBotChat(
  hostId: string,
  botId: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/chats/fresh`,
    { method: 'POST' },
  )
}

export interface BotAuditResponse {
  entries: BotAuditEntry[]
}

export function listBotAudit(
  hostId: string,
  botId: string,
  limit = 50,
): Promise<BotAuditResponse> {
  const query = `?limit=${encodeURIComponent(String(limit))}`
  return request<BotAuditResponse>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/audit${query}`,
  )
}
