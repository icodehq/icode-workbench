import { describe, expect, it } from 'vitest'
import { planWatchRefresh } from './watch-refresh'

describe('planWatchRefresh', () => {
  const loaded = new Set(['', 'src', 'src/components'])
  const expanded = new Set(['src'])

  it('refreshes only the loaded parent of a changed file', () => {
    expect(planWatchRefresh(
      { paths: ['src/main.ts', 'docs/guide.md'], rescan: false },
      loaded,
      expanded,
    )).toEqual({ full: false, directories: ['src'] })
  })

  it('refreshes an expanded directory whose own event arrives', () => {
    expect(planWatchRefresh(
      { paths: ['src'], rescan: false },
      loaded,
      expanded,
    )).toEqual({ full: false, directories: ['', 'src'] })
  })

  it('ignores events for unloaded parents and git metadata', () => {
    expect(planWatchRefresh(
      { paths: ['docs/a.md', '.git/index'], rescan: false },
      loaded,
      expanded,
    )).toEqual({ full: false, directories: [] })
  })

  it('requests a full refresh for rescans and .gitignore edits', () => {
    expect(planWatchRefresh({ paths: [], rescan: true }, loaded, expanded))
      .toEqual({ full: true, directories: [] })
    expect(planWatchRefresh({ paths: ['src/.gitignore'], rescan: false }, loaded, expanded))
      .toEqual({ full: true, directories: [] })
  })
})
