import { describe, expect, it } from 'vitest'
import { formatDuration } from './format'

describe('formatDuration', () => {
  it('carries rounded seconds into minutes', () => {
    expect(formatDuration(59_500)).toBe('1m')
    expect(formatDuration(59_999)).toBe('1m')
    expect(formatDuration(60_000)).toBe('1m')
    expect(formatDuration(119_499)).toBe('1m 59s')
    expect(formatDuration(119_500)).toBe('2m')
    expect(formatDuration(119_600)).toBe('2m')
    expect(formatDuration(119_960)).toBe('2m')
    expect(formatDuration(120_000)).toBe('2m')
    expect(formatDuration(121_000)).toBe('2m 1s')
    expect(formatDuration(659_800)).toBe('11m')
    expect(formatDuration(3_599_499)).toBe('59m 59s')
    expect(formatDuration(3_599_500)).toBe('60m')
    expect(formatDuration(10_000_000)).toBe('166m 40s')
  })

  it('keeps the seconds format when rounding stays below one minute', () => {
    expect(formatDuration(0)).toBe('0.0s')
    expect(formatDuration(9_999)).toBe('10.0s')
    expect(formatDuration(10_000)).toBe('10s')
    expect(formatDuration(59_499)).toBe('59s')
  })

  it('rejects negative and non-finite durations', () => {
    expect(formatDuration(-1)).toBe('')
    expect(formatDuration(Number.NaN)).toBe('')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('')
    expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe('')
  })
})
