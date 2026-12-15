import { describe, expect, it } from 'vitest'

import { formatChatMessageFullTime, formatChatMessageTime } from './format-chat-time'

describe('formatChatMessageTime', () => {
  const now = new Date(2026, 11, 15, 14, 0, 0)

  it('shows today as time, yesterday with the label, and older dates with date', () => {
    const today = new Date(2026, 11, 15, 9, 5, 0)
    const yesterday = new Date(2026, 11, 14, 9, 5, 0)
    const earlier = new Date(2026, 10, 20, 9, 5, 0)
    const olderYear = new Date(2025, 10, 20, 9, 5, 0)
    expect(formatChatMessageTime(today, 'en', now)).toMatch(/9:05/u)
    expect(formatChatMessageTime(yesterday, 'en', now, (time) => `Yesterday ${time}`))
      .toMatch(/^Yesterday /u)
    expect(formatChatMessageTime(earlier, 'en', now)).toMatch(/Nov/u)
    expect(formatChatMessageTime(olderYear, 'en', now)).toMatch(/2025/u)
    expect(formatChatMessageFullTime(today, 'en')).toContain('2026')
  })
})
