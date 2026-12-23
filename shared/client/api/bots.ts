import { request } from './client'
import type { Session } from '../types/session'
import type { Bot, BotCreateInput, BotList, BotUpdateInput } from '../types/bot'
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

export function updateBot(
  hostId: string,
  botId: string,
  input: BotUpdateInput,
): Promise<{ bot: Bot }> {
  return request<{ bot: Bot }>(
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

export function createBotChat(
  hostId: string,
  botId: string,
  title?: string,
): Promise<SessionLaunchResult> {
  return request<SessionLaunchResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/chats`,
    { method: 'POST', body: title === undefined ? {} : { title } },
  )
}
