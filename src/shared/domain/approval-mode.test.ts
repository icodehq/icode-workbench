import { describe, expect, it } from 'vitest'
import {
  APPROVAL_MODES,
  isApprovalMode,
  startWithoutPromptsArgs,
  supportsStartWithoutPrompts
} from './approval-mode'

describe('approval mode', () => {
  it('supports only the four verified harnesses', () => {
    expect(APPROVAL_MODES).toEqual(['default', 'unattended'])
    for (const harness of ['claude', 'codex', 'opencode', 'pi'] as const) {
      expect(supportsStartWithoutPrompts(harness)).toBe(true)
    }
    for (const harness of ['shell', 'gemini', 'aider', 'opencode2'] as const) {
      expect(supportsStartWithoutPrompts(harness)).toBe(false)
    }
  })

  it('returns no flags for the default mode or unsupported harnesses', () => {
    expect(startWithoutPromptsArgs('claude')).toEqual([])
    expect(startWithoutPromptsArgs('claude', 'default')).toEqual([])
    expect(startWithoutPromptsArgs('gemini', 'unattended')).toEqual([])
  })

  it('maps each harness to its own non-interactive flags', () => {
    expect(startWithoutPromptsArgs('claude', 'unattended')).toEqual([
      '--dangerously-skip-permissions'
    ])
    expect(startWithoutPromptsArgs('codex', 'unattended')).toEqual(['--approve-for-me'])
    expect(startWithoutPromptsArgs('opencode', 'unattended')).toEqual(['--auto'])
    expect(startWithoutPromptsArgs('pi', 'unattended')).toEqual(['--approve'])
  })

  it('recognizes only the two wire values', () => {
    expect(isApprovalMode('default')).toBe(true)
    expect(isApprovalMode('unattended')).toBe(true)
    expect(isApprovalMode('bypass')).toBe(false)
    expect(isApprovalMode(null)).toBe(false)
  })
})
