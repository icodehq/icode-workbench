import { describe, expect, it } from 'vitest'

import { pruneExpandedPath } from './FileTree'

describe('pruneExpandedPath', () => {
  it('removes a missing directory and its nested expansions', () => {
    const current = new Set([
      'web/src/components/workbench',
      'web/src/components/workbench/actions',
      'web/src/components/ui',
      'shared/workbench',
    ])
    expect([...pruneExpandedPath(current, 'web/src/components/workbench')]).toEqual([
      'web/src/components/ui',
      'shared/workbench',
    ])
  })

  it('returns the same set when nothing matches', () => {
    const current = new Set(['shared/workbench'])
    expect(pruneExpandedPath(current, 'missing')).toBe(current)
  })
})
