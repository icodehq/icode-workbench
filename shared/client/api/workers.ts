import { request } from './client'
import type { BotWorker } from '../types/worker'

export function listBotWorkers(
  hostId: string,
  botId: string,
): Promise<{ workers: BotWorker[] }> {
  return request<{ workers: BotWorker[] }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/workers`,
  )
}

export function stopBotWorker(
  hostId: string,
  botId: string,
  workerId: string,
): Promise<{ worker: BotWorker }> {
  return request<{ worker: BotWorker }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/workers/${encodeURIComponent(workerId)}/stop`,
    { method: 'POST', body: {} },
  )
}

export function cleanupBotWorker(
  hostId: string,
  botId: string,
  workerId: string,
  deleteBranch = false,
): Promise<{ worker: BotWorker }> {
  return request<{ worker: BotWorker }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/workers/${encodeURIComponent(workerId)}/cleanup`,
    { method: 'POST', body: { deleteBranch } },
  )
}

export interface BotWorkerRespondInput {
  requestId: string
  decision?: 'allow' | 'always' | 'deny'
  answers?: string[]
  reason?: string
}

export function respondBotWorker(
  hostId: string,
  botId: string,
  workerId: string,
  input: BotWorkerRespondInput,
): Promise<{ worker: BotWorker }> {
  return request<{ worker: BotWorker }>(
    `/v1/hosts/${encodeURIComponent(hostId)}/bots/${encodeURIComponent(botId)}/workers/${encodeURIComponent(workerId)}/respond`,
    { method: 'POST', body: input },
  )
}
