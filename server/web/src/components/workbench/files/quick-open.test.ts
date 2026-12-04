import { describe, expect, it } from 'vitest'
import {
  fuzzyScore,
  parseQuickOpenQuery,
  rankQuickOpen,
} from './quick-open'

describe('quick open', () => {
  it('parses a trailing line suffix', () => {
    expect(parseQuickOpenQuery('src/main.ts')).toEqual({ path: 'src/main.ts', line: null })
    expect(parseQuickOpenQuery('src/main.ts:42')).toEqual({ path: 'src/main.ts', line: 42 })
    expect(parseQuickOpenQuery('src/main.ts:0')).toEqual({ path: 'src/main.ts:0', line: null })
  })

  it('scores basename matches above deep path matches', () => {
    const basename = fuzzyScore('src/main.ts', 'main')
    const deep = fuzzyScore('vendor/legacy/src/domain/main.ts', 'main')
    expect(basename).not.toBeNull()
    expect(deep).not.toBeNull()
    expect(basename ?? 0).toBeGreaterThan(deep ?? 0)
    expect(fuzzyScore('README.md', 'zzz')).toBeNull()
  })

  it('ranks matching paths and carries the requested line', () => {
    const results = rankQuickOpen(
      ['src/main.ts', 'src/ui/mainView.tsx', 'README.md', 'docs/main.md'],
      'main:7',
    )
    expect(results).toHaveLength(3)
    expect(results[0]?.line).toBe(7)
    expect(results.every((result) => result.path.includes('main'))).toBe(true)
  })
})
