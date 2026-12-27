import { describe, expect, it } from 'vitest'
import {
  botGroupNameSuggestion,
  deriveGroupHostId,
  isCoordinatorRole,
  sameReplyMode,
  suggestedCoordinatorIndex,
} from './group-pick'

describe('group pick helpers', () => {
  it('suggests names from two or more picked member names', () => {
    expect(botGroupNameSuggestion([])).toBeNull()
    expect(botGroupNameSuggestion(['Nova'])).toBeNull()
    expect(botGroupNameSuggestion(['Nova', 'Scribe'])).toEqual({ kind: 'two', a: 'Nova', b: 'Scribe' })
    expect(botGroupNameSuggestion(['Nova', 'Scribe', 'Patch']))
      .toEqual({ kind: 'three', a: 'Nova', b: 'Scribe', c: 'Patch' })
    expect(botGroupNameSuggestion(['Nova', 'Scribe', 'Patch', 'Forge']))
      .toEqual({ kind: 'more', a: 'Nova', b: 'Scribe', count: 2 })
    expect(botGroupNameSuggestion(['  Nova ', '', 'Scribe']))
      .toEqual({ kind: 'two', a: 'Nova', b: 'Scribe' })
  })

  it('prefers a coordinator role, in either language, over the first member', () => {
    expect(isCoordinatorRole('Chief of Staff')).toBe(false)
    expect(isCoordinatorRole('Room Coordinator')).toBe(true)
    expect(isCoordinatorRole('总管')).toBe(true)
    expect(suggestedCoordinatorIndex([])).toBe(-1)
    expect(suggestedCoordinatorIndex([{ role: 'Writer' }, { role: 'Coordinator' }])).toBe(1)
    expect(suggestedCoordinatorIndex([{ role: 'Writer' }, { role: 'Builder' }])).toBe(0)
    expect(suggestedCoordinatorIndex([{ role: 'Writer' }, { role: '总管' }])).toBe(1)
  })

  it('derives the room host from the picked members', () => {
    expect(deriveGroupHostId([], 'hst_local')).toBeNull()
    expect(deriveGroupHostId(['hst_remote'], 'hst_local')).toBe('hst_remote')
    expect(deriveGroupHostId(['hst_remote', 'hst_remote'], 'hst_local')).toBe('hst_remote')
    // A cross-computer room lives on the local computer when one picked bot is there.
    expect(deriveGroupHostId(['hst_remote', 'hst_local'], 'hst_local')).toBe('hst_local')
    // Otherwise it lives on the first picked member's computer.
    expect(deriveGroupHostId(['hst_mac', 'hst_linux'], 'hst_local')).toBe('hst_mac')
    expect(deriveGroupHostId(['hst_mac', 'hst_linux'], null)).toBe('hst_mac')
  })

  it('compares reply modes by kind and default replier', () => {
    expect(sameReplyMode({ kind: 'all' }, { kind: 'all' })).toBe(true)
    expect(sameReplyMode({ kind: 'bot', botId: 'a' }, { kind: 'bot', botId: 'a' })).toBe(true)
    expect(sameReplyMode({ kind: 'bot', botId: 'a' }, { kind: 'bot', botId: 'b' })).toBe(false)
    expect(sameReplyMode({ kind: 'mentions' }, { kind: 'all' })).toBe(false)
  })
})
