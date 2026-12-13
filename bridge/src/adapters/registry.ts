import type { AdapterDescription, HarnessId } from '../protocol/types'
import { BridgeError, ErrorCodes } from '../protocol/errors'
import type { AgentAdapter } from './types'

export class AdapterRegistry {
  private readonly byHarness: Map<HarnessId, AgentAdapter>

  constructor(adapters: readonly AgentAdapter[]) {
    this.byHarness = new Map()
    for (const adapter of adapters) {
      if (this.byHarness.has(adapter.harness)) {
        throw new Error(`adapter ${adapter.harness} registered twice`)
      }
      this.byHarness.set(adapter.harness, adapter)
    }
  }

  get(harness: HarnessId): AgentAdapter {
    const adapter = this.byHarness.get(harness)
    if (adapter === undefined) {
      throw new BridgeError(ErrorCodes.unsupportedHarness, `unsupported harness: ${harness}`)
    }
    return adapter
  }

  descriptions(): AdapterDescription[] {
    return [...this.byHarness.values()].map((adapter) => ({
      harness: adapter.harness,
      adapterVersion: adapter.version,
      capabilities: adapter.capabilities(),
      permissionModes: [...(adapter.permissionModes ?? ['ask', 'full-access'])],
      permissionModeControl: adapter.permissionModeControl ?? 'host',
    }))
  }

  has(harness: HarnessId): boolean {
    return this.byHarness.has(harness)
  }
}
