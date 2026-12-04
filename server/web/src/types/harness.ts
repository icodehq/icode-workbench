export interface HarnessCapabilities {
  hook: boolean
  program: boolean
  title: boolean
  plugin: boolean
}

export interface Harness {
  id: string
  label: string
  group: string
  status: 'available' | 'unavailable' | 'detection_failed'
  reason?: string
  version?: string
  capabilities: HarnessCapabilities
}
