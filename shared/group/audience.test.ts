import { describe, expect, it } from 'vitest'

import type { BotGroupReplyMode } from '@shared/client/types/group'
import {
  groupAudienceLabel,
  parseGroupCompactCommand,
  resolveGroupAudiencePreview,
  type GroupAudienceMember,
} from './audience'

const members: GroupAudienceMember[] = [
  { id: 'm_scout', botId: 'scout', name: 'Scout' },
  { id: 'm_sage', botId: 'sage', name: 'Sage Bot' },
]

const translation = (key: string, vars?: Record<string, string | number>): string => (
  key.replace(/\{(\w+)\}/gu, (match, name: string) => (
    vars?.[name] === undefined ? match : String(vars[name])
  ))
)

describe('parseGroupCompactCommand', () => {
  const valid: Array<[string, string?]> = [
    ['/compact', undefined],
    ['@Scout /compact', undefined],
    ['@Scout, @Sage Bot: /compact', undefined],
    ['@everyone /compact', undefined],
    ['@Scout\uFF0C/compact', undefined],
    ['@Scout\n@Sage Bot /compact', undefined],
    ['@Scout\n    \n/compact', undefined],
    ['/compact @Scout', '@Scout'],
    ['@Scout /compact keep the dates\nand the names', 'keep the dates\nand the names'],
    ['/compact keep what @Scout said', 'keep what @Scout said'],
    ['/compact /compact', '/compact'],
  ]
  for (const [text, instructions] of valid) {
    it(`parses ${JSON.stringify(text)}`, () => {
      const parsed = parseGroupCompactCommand(text, members)
      expect(parsed).not.toBeNull()
      expect(parsed?.command).toEqual({
        name: 'compact',
        ...(instructions === undefined ? {} : { instructions }),
      })
    })
  }

  const invalid = [
    'Please run /compact when you can',
    '@Scout what does /compact do?',
    '`/compact`',
    '@Scout `/compact`',
    '```\n/compact\n```',
    '@Scout\n\n    /compact',
    '@Scout\n\n\t/compact',
    '@Scout\n\n   \t/compact',
    '@Scout\n\n    , /compact',
    '@Scout\n\n    @Sage Bot /compact',
    '"example" @Scout /compact',
    '`example` @Scout /compact',
    '> /compact',
    '/compact/notes.md',
    '/compacted',
    '/clear /compact',
    '@Nobody /compact',
    '? /compact or /clear @Sage Bot',
  ]
  for (const text of invalid) {
    it(`rejects ${JSON.stringify(text)}`, () => {
      expect(parseGroupCompactCommand(text, members)).toBeNull()
    })
  }

  it('does not treat a compact post with images as a command', () => {
    expect(parseGroupCompactCommand('@Scout /compact', members, true)).toBeNull()
  })
})

describe('compact audience rules', () => {
  const replies: Array<[BotGroupReplyMode, string[]]> = [
    [{ kind: 'bot', botId: 'scout' }, ['m_scout']],
    [{ kind: 'bot', botId: 'sage' }, ['m_sage']],
    [{ kind: 'all' }, ['m_scout', 'm_sage']],
    [{ kind: 'mentions' }, []],
  ]
  const names: Array<[string, string[]]> = [
    ['', []],
    ['@Scout ', ['m_scout']],
    ['@Sage Bot ', ['m_sage']],
    ['@everyone ', ['m_scout', 'm_sage']],
  ]
  for (const [replyMode, replyIds] of replies) {
    for (const [prefix, named] of names) {
      for (const command of ['/compact', '/compact keep what @Scout said']) {
        it(`Replies=${JSON.stringify(replyMode)} "${prefix}${command}"`, () => {
          const preview = resolveGroupAudiencePreview(`${prefix}${command}`, members, replyMode)
          const expected = named.length > 0 ? named : replyIds
          expect(preview.command).not.toBeNull()
          expect(preview.recipients.map((member) => member.id)).toEqual(expected)
          expect(preview.kind).toBe(
            expected.length === 0 ? 'mentions-only' : expected.length === 1 ? 'member' : 'members',
          )
        })
      }
    }
  }
  it('words the composer audience label', () => {
    expect(groupAudienceLabel(resolveGroupAudiencePreview('/compact', members, { kind: 'mentions' }), translation))
      .toBe('Only when mentioned')
    expect(groupAudienceLabel(resolveGroupAudiencePreview('@Scout hi', members, { kind: 'mentions' }), translation))
      .toBe('Scout')
    expect(groupAudienceLabel(resolveGroupAudiencePreview('@everyone hi', members, { kind: 'mentions' }), translation))
      .toBe('All bots')
    expect(groupAudienceLabel(resolveGroupAudiencePreview('hi', members, { kind: 'all' }), translation))
      .toBe('2 bots')
  })
})
