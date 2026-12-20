import { describe, expect, it } from 'vitest'
import { parseUnifiedDiff, type DiffLine } from '@shared/workbench/files/parse-unified-diff'
import {
  anchorForDiffLine,
  diffContentHash,
  excerptForLineText,
  matchReviewThreadToLines,
  parsedDiffLines,
  sideLineNumber,
  threadMatchesPath,
} from './review-anchors'

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,5 +1,5 @@',
  ' context one',
  '-old line',
  '+new line',
  ' context two',
  ' context three',
  '',
].join('\n')

describe('review anchors', () => {
  const lines = parsedDiffLines(parseUnifiedDiff(PATCH))

  it('picks the new side for additions/context and old side for removals', () => {
    const removed = lines.find((line) => line.kind === 'remove')
    const added = lines.find((line) => line.kind === 'add')
    const context = lines.find((line) => line.text === 'context one')
    if (!removed || !added || !context) throw new Error('missing diff lines')
    expect(sideLineNumber(removed, 'old')).toBe(2)
    expect(anchorForDiffLine(removed)).toEqual({ side: 'old', line: 2, excerpt: 'old line' })
    expect(anchorForDiffLine(added)).toEqual({ side: 'new', line: 2, excerpt: 'new line' })
    expect(anchorForDiffLine(context)).toEqual({ side: 'new', line: 1, excerpt: 'context one' })
  })

  it('caps excerpts at 500 characters and matches a capped excerpt', () => {
    const long = 'x'.repeat(600)
    const excerpt = excerptForLineText(long)
    expect(excerpt).toHaveLength(500)
    const line: DiffLine = { kind: 'add', text: long, crlf: false, oldLine: null, newLine: 2 }
    const match = matchReviewThreadToLines(
      { side: 'new', line: 2, excerpt },
      [line],
    )
    expect(match).toMatchObject({ line, relocated: false, outdated: false })
  })

  it('relocates a unique excerpt and marks missing anchors outdated', () => {
    const relocated = matchReviewThreadToLines(
      { side: 'new', line: 99, excerpt: 'context three' },
      lines,
    )
    expect(relocated.line?.text).toBe('context three')
    expect(relocated.relocated).toBe(true)
    expect(relocated.outdated).toBe(false)

    const outdated = matchReviewThreadToLines(
      { side: 'new', line: 2, excerpt: 'gone line' },
      lines,
    )
    expect(outdated).toMatchObject({ line: null, outdated: true })

    const wrongSide = matchReviewThreadToLines(
      { side: 'new', line: 2, excerpt: 'old line' },
      lines,
    )
    expect(wrongSide.outdated).toBe(true)
  })

  it('matches renamed paths and hashes patch content', () => {
    expect(threadMatchesPath({ filePath: 'b.ts', oldPath: 'a.ts' }, 'a.ts')).toBe(true)
    expect(threadMatchesPath({ filePath: 'b.ts', oldPath: 'a.ts' }, 'c.ts')).toBe(false)
    expect(diffContentHash(PATCH)).toBe(diffContentHash(PATCH))
    expect(diffContentHash(PATCH)).not.toBe(diffContentHash(`${PATCH}\n+more`))
  })
})
