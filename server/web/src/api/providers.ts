import { request } from './client'
import type { Provider } from '../types/provider'

export function listProviders(): Promise<{ providers: Provider[] }> {
  return request<{ providers: Provider[] }>('/v1/providers')
}
