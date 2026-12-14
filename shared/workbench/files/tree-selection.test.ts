import { describe, expect, it } from 'vitest'
import type { FileEntry } from '@shared/client/types/files'
import {
  EMPTY_SELECTION,
  collapseSelectedPaths,
  flattenVisibleRows,
  pruneSelection,
  selectAll,
  selectRow,
  summarizeSelection,
} from '@shared/workbench/files/tree-selection'

const entry = (path: string, kind: FileEntry['kind']): FileEntry => ({
  name: path.split('/').pop() ?? path,
  path,
  kind,
})

const children: Record<string, FileEntry[]> = {
  '': [entry('src', 'directory'), entry('README.md', 'file')],
  src: [entry('src/main.ts', 'file'), entry('src/ui', 'directory')],
  'src/ui': [entry('src/ui/button.tsx', 'file')],
}

describe('tree selection', () => {
  it('flattens only expanded directories', () => {
    expect(flattenVisibleRows(children, new Set()).map((row) => row.entry.path)).toEqual([
      'src',
      'README.md',
    ])
    expect(flattenVisibleRows(children, new Set(['src'])).map((row) => row.entry.path)).toEqual([
      'src',
      'src/main.ts',
      'src/ui',
      'README.md',
    ])
  })

  it('supports toggle and range selection over visible rows', () => {
    const rows = flattenVisibleRows(children, new Set(['src']))
    let state = selectRow(EMPTY_SELECTION, rows, 'src/main.ts')
    expect([...state.selected]).toEqual(['src/main.ts'])

    state = selectRow(state, rows, 'src/ui', { toggle: true })
    expect([...state.selected].sort()).toEqual(['src/main.ts', 'src/ui'])

    const ranged = selectRow(state, rows, 'README.md', { range: true })
    expect([...ranged.selected]).toEqual(['src/ui', 'README.md'])
  })

  it('prunes selection, summarizes kinds, and collapses descendants', () => {
    const rows = flattenVisibleRows(children, new Set(['src']))
    const pruned = pruneSelection(
      { selected: new Set(['src/main.ts', 'gone']), anchor: 'gone', focused: 'gone' },
      rows,
    )
    expect([...pruned.selected]).toEqual(['src/main.ts'])
    expect(pruned.focused).toBe('src/main.ts')

    expect(summarizeSelection(rows, new Set(['src', 'src/main.ts', 'README.md']))).toEqual({
      total: 3,
      files: 2,
      directories: 1,
    })
    expect(collapseSelectedPaths(['src/main.ts', 'src', 'src/ui'])).toEqual(['src'])
    expect(selectAll(rows).selected.size).toBe(rows.length)
  })
})
