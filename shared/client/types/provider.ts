export interface Provider {
  id: string
  harness: string
  name: string
  baseUrl: string
  model: string
  authStyle: string
  hasKey: boolean
}

export interface ProviderProbe {
  ok: boolean
  code: string
  status: number
  latencyMs: number
  message: string
}

export interface ProviderProbeResult {
  probe: ProviderProbe
}
