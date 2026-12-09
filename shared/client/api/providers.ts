import { request } from './client'
import type { Provider, ProviderProbeResult } from '../types/provider'

export interface ProviderInput {
  harness: string
  name: string
  baseUrl: string
  model: string
  authStyle?: string
  apiKey: string
}

export interface ProviderPatch {
  harness?: string
  name?: string
  baseUrl?: string
  model?: string
  authStyle?: string
  apiKey?: string
}

export function listProviders(): Promise<{ providers: Provider[] }> {
  return request<{ providers: Provider[] }>('/v1/providers')
}

export function createProvider(input: ProviderInput): Promise<{ provider: Provider }> {
  return request<{ provider: Provider }>('/v1/providers', {
    method: 'POST',
    body: input,
  })
}

export function updateProvider(
  providerId: string,
  patch: ProviderPatch,
): Promise<{ provider: Provider }> {
  return request<{ provider: Provider }>(
    `/v1/providers/${encodeURIComponent(providerId)}`,
    { method: 'PATCH', body: patch },
  )
}

export function deleteProvider(providerId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/v1/providers/${encodeURIComponent(providerId)}`,
    { method: 'DELETE' },
  )
}

export function probeProvider(
  hostId: string,
  providerId: string,
): Promise<ProviderProbeResult> {
  return request<ProviderProbeResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/providers/${encodeURIComponent(providerId)}/probe`,
    { method: 'POST' },
  )
}
