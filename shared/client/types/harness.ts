export interface HarnessCapabilities {
  hook: boolean
  program: boolean
  title: boolean
  plugin: boolean
  chat?: boolean
  chatPermissionModes?: string[]
  chatSteer?: boolean
  chatQuestions?: boolean
  chatImages?: boolean
  chatModels?: boolean
  chatCommands?: boolean
  chatInstructions?: boolean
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
