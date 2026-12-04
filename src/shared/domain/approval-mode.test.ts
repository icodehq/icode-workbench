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

  it('always bypasses permissions for Claude Code', () => {
    expect(startWithoutPromptsArgs('claude')).toEqual(['--dangerously-skip-permissions'])
    expect(startWithoutPromptsArgs('claude', 'default')).toEqual([
      '--dangerously-skip-permissions'
    ])
    expect(startWithoutPromptsArgs('claude', 'unattended')).toEqual([
      '--dangerously-skip-permissions'
    ])
  })

  it('returns no flags for other default-mode or unsupported harnesses', () => {
    expect(startWithoutPromptsArgs('codex')).toEqual([])
    expect(startWithoutPromptsArgs('opencode')).toEqual([])
    expect(startWithoutPromptsArgs('pi')).toEqual([])
    expect(startWithoutPromptsArgs('gemini', 'unattended')).toEqual([])
  })

  it('maps each harness to its own non-interactive flags', () => {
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
