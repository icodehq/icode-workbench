import { describe, expect, it } from 'vitest'
import {
  deriveGroupMentionTrigger,
  filterGroupMentionCandidates,
  highlightGroupMentionName,
  insertGroupMentionAtSelection,
  insertGroupMentionAtToken,
  isGroupMentionBoundaryBefore,
} from './group-mention-picker'

const members = [
  { id: 'gmem_nova', name: 'Nova' },
  { id: 'gmem_novabot', name: 'Nova Bot' },
  { id: 'gmem_patch', name: 'Patch' },
  { id: 'gmem_verity', name: 'Verity' },
]

describe('group mention picker helpers', () => {
  it('triggers only where the server mention parser would recognize @', () => {
    expect(deriveGroupMentionTrigger('@', 1, members)).toEqual({
      tokenStart: 0, query: '', tokenKey: '@:0',
    })
    expect(deriveGroupMentionTrigger('hi @Ve', 6, members)).toEqual({
      tokenStart: 3, query: 'Ve', tokenKey: '@:3',
    })
    // CJK punctuation is not a word rune, so the mention parser recognizes this.
    expect(deriveGroupMentionTrigger('你好，@Ve', 6, members)).toEqual({
      tokenStart: 3, query: 'Ve', tokenKey: '@:3',
    })
    expect(deriveGroupMentionTrigger('（@Verity）', 8, members)).toEqual({
      tokenStart: 1, query: 'Verity', tokenKey: '@:1',
    })
    expect(deriveGroupMentionTrigger('你好@Verity', 7, members)).toBeNull()
    expect(deriveGroupMentionTrigger('foo@bar', 7, members)).toBeNull()
    expect(deriveGroupMentionTrigger('me@example.com', 14, members)).toBeNull()
    expect(deriveGroupMentionTrigger('https://x/@y', 12, members)).toBeNull()
    expect(deriveGroupMentionTrigger('node_modules.@Nova', 18, members)).toBeNull()
    expect(deriveGroupMentionTrigger('@@Nova', 6, members)).toBeNull()
    expect(isGroupMentionBoundaryBefore('你好，@', 3)).toBe(true)
    expect(isGroupMentionBoundaryBefore('你好@', 2)).toBe(false)
    expect(isGroupMentionBoundaryBefore('😀@', 2)).toBe(true)
  })

  it('works mid-draft and respects the caret position', () => {
    const value = 'ask @Ve about it'
    expect(deriveGroupMentionTrigger(value, 7, members)).toEqual({
      tokenStart: 4, query: 'Ve', tokenKey: '@:4',
    })
    expect(deriveGroupMentionTrigger(value, 5, members)).toEqual({
      tokenStart: 4, query: '', tokenKey: '@:4',
    })
    expect(deriveGroupMentionTrigger(value, 3, members)).toBeNull()
    expect(deriveGroupMentionTrigger('prefix @Nova', 4, members)).toBeNull()
  })

  it('spans spaces while a member name still matches', () => {
    expect(deriveGroupMentionTrigger('@Nova ', 6, members)).toEqual({
      tokenStart: 0, query: 'Nova ', tokenKey: '@:0',
    })
    expect(deriveGroupMentionTrigger('@Nova B', 8, members)).toEqual({
      tokenStart: 0, query: 'Nova B', tokenKey: '@:0',
    })
    expect(deriveGroupMentionTrigger('@Nova Bot', 9, members)?.query).toBe('Nova Bot')
    // No spaced name matches, so the composer treats the space as leaving the token.
    expect(deriveGroupMentionTrigger('@Nova zz', 9, members)).toBeNull()
    expect(deriveGroupMentionTrigger('@Nova ', 6, [members[0]!])).toBeNull()
    // A single-word query with no match stays open for the empty state.
    expect(deriveGroupMentionTrigger('@zz', 3, members)).toEqual({
      tokenStart: 0, query: 'zz', tokenKey: '@:0',
    })
  })

  it('bounds the query length and single-line text', () => {
    const long = `@${'x'.repeat(65)}`
    expect(deriveGroupMentionTrigger(long, long.length, members)).toBeNull()
    expect(deriveGroupMentionTrigger(`@Nova\nline`, 10, members)).toBeNull()
  })

  it('filters members case-insensitively by substring in room order, with @everyone last', () => {
    expect(filterGroupMentionCandidates(members, '').map((entry) => entry.name))
      .toEqual(['Nova', 'Nova Bot', 'Patch', 'Verity', 'everyone'])
    expect(filterGroupMentionCandidates(members, 'NO').map((entry) => entry.name))
      .toEqual(['Nova', 'Nova Bot'])
    expect(filterGroupMentionCandidates(members, 'nova b').map((entry) => entry.name))
      .toEqual(['Nova Bot'])
    expect(filterGroupMentionCandidates(members, 'rit').map((entry) => entry.name))
      .toEqual(['Verity'])
    expect(filterGroupMentionCandidates(members, 'every').map((entry) => entry.name))
      .toEqual(['everyone'])
    expect(filterGroupMentionCandidates(members, 'zzz')).toEqual([])
    expect(filterGroupMentionCandidates(members, '', { everyone: false }).map((entry) => entry.name))
      .toEqual(['Nova', 'Nova Bot', 'Patch', 'Verity'])
    expect(filterGroupMentionCandidates(members, '@Nova')).toEqual([])
  })

  it('highlights the first matched substring case-insensitively', () => {
    expect(highlightGroupMentionName('Nova Bot', 'bot')).toEqual({
      before: 'Nova ', match: 'Bot', after: '',
    })
    expect(highlightGroupMentionName('Verity', 've')).toEqual({
      before: '', match: 'Ve', after: 'rity',
    })
    expect(highlightGroupMentionName('Verity', '')).toEqual({
      before: 'Verity', match: '', after: '',
    })
    expect(highlightGroupMentionName('Verity', 'zz')).toEqual({
      before: 'Verity', match: '', after: '',
    })
  })

  it('inserts a mention over the typed token with a trailing space', () => {
    expect(insertGroupMentionAtToken('@Ve', 0, 3, 'Verity')).toEqual({
      value: '@Verity ', caret: 8,
    })
    expect(insertGroupMentionAtToken('hi @Ve there', 3, 6, 'Verity')).toEqual({
      value: 'hi @Verity  there', caret: 11,
    })
    expect(insertGroupMentionAtToken('@', 0, 1, 'everyone')).toEqual({
      value: '@everyone ', caret: 10,
    })
    expect(insertGroupMentionAtToken('@Nova @Pa', 6, 9, 'Patch')).toEqual({
      value: '@Nova @Patch ', caret: 13,
    })
    expect(insertGroupMentionAtToken('@Nova @Nova', 6, 11, 'Nova')).toEqual({
      value: '@Nova @Nova ', caret: 12,
    })
    expect(insertGroupMentionAtToken('hi', 0, 2, '   ')).toBeNull()
  })

  it('inserts a mention at the caret with tidy spacing for the @ button', () => {
    expect(insertGroupMentionAtSelection('', 0, 0, 'Nova')).toEqual({
      value: '@Nova ', caret: 6,
    })
    expect(insertGroupMentionAtSelection('hello', 5, 5, 'Nova')).toEqual({
      value: 'hello @Nova ', caret: 12,
    })
    expect(insertGroupMentionAtSelection('hello ', 6, 6, 'Nova')).toEqual({
      value: 'hello @Nova ', caret: 12,
    })
    expect(insertGroupMentionAtSelection('hi there', 3, 3, 'Nova')).toEqual({
      value: 'hi @Nova there', caret: 9,
    })
    expect(insertGroupMentionAtSelection('replace me', 0, 10, 'Nova')).toEqual({
      value: '@Nova ', caret: 6,
    })
    expect(insertGroupMentionAtSelection('', 0, 0, 'Nova Bot')).toEqual({
      value: '@Nova Bot ', caret: 10,
    })
  })
})
