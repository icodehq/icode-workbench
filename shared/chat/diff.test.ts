import { describe, expect, it } from 'vitest'

import { diffTextStats, parseDiffText } from './diff'

describe('parseDiffText', () => {
  it('marks additions, removals, context and meta rows', () => {
    expect(parseDiffText([
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' same',
      '-old',
      '+new',
      '⋯',
    ].join('\n'))).toEqual([
      { kind: 'meta', text: '--- a/src/a.ts' },
      { kind: 'meta', text: '+++ b/src/a.ts' },
      { kind: 'meta', text: '@@ -1,2 +1,2 @@' },
      { kind: 'context', text: 'same' },
      { kind: 'del', text: 'old' },
      { kind: 'add', text: 'new' },
      { kind: 'meta', text: '⋯' },
    ])
  })

  it('counts only added and removed lines', () => {
    expect(diffTextStats(' one\n-two\n+TWO\n+TWO AGAIN')).toEqual({ additions: 2, deletions: 1 })
    expect(parseDiffText('')).toEqual([])
  })
})
