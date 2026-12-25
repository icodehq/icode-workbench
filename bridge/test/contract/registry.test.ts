import { describe, expect, it } from 'vitest'
import { AdapterRegistry } from '../../src/adapters/registry'
import { createAdapters } from '../../src/adapters'

describe('adapter registry', () => {
  it('registers all five harnesses', () => {
    const registry = new AdapterRegistry(createAdapters())
    const descriptions = registry.descriptions()

    expect(descriptions.map((entry) => entry.harness).sort()).toEqual([
      'antigravity',
      'claude',
      'codex',
      'opencode',
      'pi',
    ])
    for (const description of descriptions) {
      expect(description.capabilities.prompt).toBe(true)
      expect(description.capabilities.cancel).toBe(true)
    }

    const byHarness = new Map(descriptions.map((entry) => [entry.harness, entry]))
    expect(byHarness.get('claude')).toMatchObject({
      permissionModes: ['ask', 'accept-edits', 'auto', 'full-access'],
      permissionModeControl: 'adapter',
    })
    expect(byHarness.get('codex')).toMatchObject({
      permissionModes: ['ask', 'auto', 'full-access'],
      permissionModeControl: 'adapter',
      capabilities: { permissions: true },
    })
    expect(byHarness.get('opencode')).toMatchObject({
      permissionModes: ['ask', 'full-access'],
      permissionModeControl: 'host',
    })
    expect(byHarness.get('pi')).toMatchObject({
      permissionModes: [],
      permissionModeControl: 'none',
    })
    expect(byHarness.get('antigravity')).toMatchObject({
      permissionModes: ['ask', 'full-access'],
      permissionModeControl: 'host',
      capabilities: {
        prompt: true,
        permissions: true,
        questions: true,
        images: false,
        models: true,
        resume: true,
        usage: true,
        instructions: true,
      },
    })
  })
})
