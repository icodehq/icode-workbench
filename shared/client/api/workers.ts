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
