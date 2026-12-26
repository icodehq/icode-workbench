import { describe, expect, it } from 'vitest'
import {
  appendGroupMention,
  findGroupMentions,
  mentionedGroupMemberIds,
  splitGroupMentions,
} from './group-mentions'

const members = [
  { id: 'gmem_nova', name: 'Nova' },
  { id: 'gmem_novabot', name: 'Nova Bot' },
  { id: 'gmem_patch', name: 'Patch' },
]

describe('group mentions', () => {
  it('matches multiword names longest-first and case-insensitively', () => {
    const matches = findGroupMentions('Ask @Nova Bot and @nova then @PATCH', members)
    expect(matches.map((match) => [match.raw, match.memberId])).toEqual([
      ['@Nova Bot', 'gmem_novabot'],
      ['@nova', 'gmem_nova'],
      ['@PATCH', 'gmem_patch'],
    ])
    expect(mentionedGroupMemberIds('@Nova and @Nova', members)).toEqual(['gmem_nova'])
  })

  it('ignores mentions in inline code and fenced code', () => {
    const matches = findGroupMentions(
      'use `@Nova`\n```\n@Patch\n```\n@Nova Bot',
      members,
    )
    expect(matches.map((match) => match.memberId)).toEqual(['gmem_novabot'])
    expect(findGroupMentions('~~~\n@Nova\n~~~', members)).toEqual([])
  })

  it('respects boundaries and recognizes @everyone only when allowed', () => {
    expect(findGroupMentions('mail foo@Nova and @Novax', members)).toEqual([])
    const everyone = findGroupMentions('@everyone ship @Nova', members)
    expect(everyone[0]).toMatchObject({ kind: 'everyone', raw: '@everyone' })
    expect(findGroupMentions('@everyone', members, { everyone: false })).toEqual([])
  })

  it('splits owner post text into mention segments and appends chips', () => {
    expect(splitGroupMentions('Hi @Nova and @everyone!', members)).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'mention', text: '@Nova', match: expect.objectContaining({ memberId: 'gmem_nova' }) },
      { type: 'text', text: ' and ' },
      { type: 'mention', text: '@everyone', match: expect.objectContaining({ kind: 'everyone' }) },
      { type: 'text', text: '!' },
    ])
    expect(appendGroupMention('', 'Nova')).toBe('@Nova ')
    expect(appendGroupMention('hello', 'Nova')).toBe('hello @Nova ')
    expect(appendGroupMention('hello ', '@Nova')).toBe('hello @Nova ')
  })
})
