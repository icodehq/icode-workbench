import { request } from './client'

export interface ContinuityImpacted {
  total: number
  terminals: number
  chats: number
  botChats: number
  groupSeats: number
  resumableChats: number
  sessions?: Array<{ id: string; title: string; kind: string; state: string }>
}

export interface ContinuityState {
  schema: number
  architecture: string
  firstBootAt: string
  fromVersion: string
  toVersion: string
  migrationId: string
  preContinuityBackup?: string
  impacted: ContinuityImpacted
  summaryShownAt?: string
  acknowledgedAt?: string
}

export interface ContinuityResponse {
  continuity: ContinuityState | null
  needsSummary: boolean
}

export function getContinuity(signal?: AbortSignal): Promise<ContinuityResponse> {
  return request<ContinuityResponse>('/v1/continuity', { signal })
}

export function markContinuitySummaryShown(): Promise<ContinuityResponse> {
  return request<ContinuityResponse>('/v1/continuity/summary-shown', { method: 'POST' })
}

export function acknowledgeContinuity(): Promise<ContinuityResponse> {
  return request<ContinuityResponse>('/v1/continuity/ack', { method: 'POST' })
}
