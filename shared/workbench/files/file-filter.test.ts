import { describe, expect, it } from 'vitest'
import { buildFilteredFileTree, fileFilterTokens } from './file-filter'

describe('file filter tree', () => {
  const paths = [
    'README.md',
    'src/App.tsx',
    'src/components/Button.tsx',
    'src/components/Card.tsx',
    'src/hooks/useFiles.ts',
    'docs/guide.md',
  ]

  it('keeps only matching files and their ancestor directories', () => {
    const tree = buildFilteredFileTree(paths, 'BUTTON', new Set())
    expect(tree.matches).toBe(1)
    expect(tree.rows.map((row) => `${row.depth}:${row.entry.path}`)).toEqual([
      '0:src',
      '1:src/components',
      '2:src/components/Button.tsx',
    ])
    expect([...tree.directories].sort()).toEqual(['src', 'src/components'])
  })

  it('requires every whitespace token and matches directory segments', () => {
    expect(fileFilterTokens('  src   card ')).toEqual(['src', 'card'])
    const tree = buildFilteredFileTree(paths, 'src card', new Set())
    expect(tree.rows.map((row) => row.entry.path)).toEqual([
      'src',
      'src/components',
      'src/components/Card.tsx',
    ])
    expect(tree.matches).toBe(1)
  })

  it('respects collapsed matching directories', () => {
    const tree = buildFilteredFileTree(paths, 'tsx', new Set(['src/components']))
    expect(tree.rows.map((row) => row.entry.path)).toEqual([
      'src',
      'src/components',
      'src/App.tsx',
    ])
    expect(tree.matches).toBe(3)
  })

  it('scopes matches to a folder and matches its relative path', () => {
    const tree = buildFilteredFileTree(paths, 'button', new Set(), undefined, 'src')
    expect(tree.matches).toBe(1)
    expect(tree.rows.map((row) => `${row.depth}:${row.entry.path}`)).toEqual([
      '0:src/components',
      '1:src/components/Button.tsx',
    ])
    expect(buildFilteredFileTree(paths, 'README', new Set(), undefined, 'src').matches).toBe(0)
  })

  it('compacts single-child folder chains when compact folders are enabled', () => {
    const tree = buildFilteredFileTree(
      ['src/features/auth/session.ts', 'README.md'],
      'session',
      new Set(),
      undefined,
      '',
      true,
    )
    expect(tree.rows.map((row) => [row.displayName, row.depth])).toEqual([
      ['src/features/auth', 0],
      ['session.ts', 1],
    ])
  })

  it('returns an empty tree for an empty query or no matches', () => {
    expect(buildFilteredFileTree(paths, '   ', new Set()).rows).toHaveLength(0)
    expect(buildFilteredFileTree(paths, 'nope', new Set()).rows).toHaveLength(0)
  })
})
