import { describe, expect, it } from 'vitest'
import { formatElapsed, harnessLabel, harnessLetter, platformLabel, withAlpha } from './display'

describe('fleet display helpers', () => {
  it('maps harnesses to display names and compact marks', () => {
    expect(harnessLabel('claude')).toBe('Claude Code')
    expect(harnessLabel('codex')).toBe('Codex')
    expect(harnessLabel('shell')).toBe('Shell')
    expect(harnessLabel('custom')).toBe('Custom')
    expect(harnessLetter('claude')).toBe('C')
    expect(harnessLetter('codex')).toBe('X')
    expect(harnessLetter('gemini')).toBe('G')
  })

  it('formats platforms and elapsed durations', () => {
    expect(platformLabel('darwin')).toBe('macOS')
    expect(platformLabel('win32')).toBe('Windows')
    expect(platformLabel('linux')).toBe('Linux')
    expect(formatElapsed(1_000, 42_000)).toBe('41s')
    expect(formatElapsed(1_000, 121_000)).toBe('2m')
    expect(formatElapsed(1_000, 1_000 + 3 * 3600_000)).toBe('3h')
    expect(formatElapsed(1_000, 1_000 + 2 * 86400_000)).toBe('2d')
    expect(formatElapsed(0, 5_000)).toBe('')
  })

  it('adds an alpha channel to theme hex colors', () => {
    expect(withAlpha('#b45309', 0.42)).toBe('#b453096b')
    expect(withAlpha('#fff', 0.5)).toBe('#fff')
  })
})
