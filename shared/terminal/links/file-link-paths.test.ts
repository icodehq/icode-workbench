import { describe, expect, it } from 'vitest'

import { extractTerminalFileLinks } from './file-link-detection'
import {
  parseFileLinkLocation,
  parseFileUriLink,
  resolveTerminalFileLink,
} from './file-link-paths'

describe('terminal file link detection', () => {
  it('finds relative paths with line and column suffixes', () => {
    const links = extractTerminalFileLinks('Edited src/app.ts:42:5 and README.md.')
    expect(links).toEqual([
      expect.objectContaining({ pathText: 'src/app.ts', line: 42, column: 5 }),
      expect.objectContaining({ pathText: 'README.md', line: null, column: null }),
    ])
  })

  it('detects file URIs and markdown destinations', () => {
    const links = extractTerminalFileLinks(
      'open file:///work/proj/src/a.ts:12:3 and [app](src/app.ts:9)',
    )
    expect(links).toEqual([
      expect.objectContaining({ pathText: '/work/proj/src/a.ts', line: 12, column: 3 }),
      expect.objectContaining({ pathText: 'src/app.ts', line: 9, column: null }),
    ])
  })

  it('detects quoted paths with spaces without swallowing quotes', () => {
    const links = extractTerminalFileLinks('wrote "src/my file.ts:3" now')
    expect(links).toEqual([
      expect.objectContaining({
        pathText: 'src/my file.ts',
        line: 3,
        column: null,
        displayText: 'src/my file.ts:3',
      }),
    ])
  })

  it('never treats parts of HTTP URLs as file links', () => {
    expect(extractTerminalFileLinks('see https://example.com/src/a.ts:12')).toEqual([])
  })
})

describe('terminal file link resolution', () => {
  it('resolves relative paths against the session cwd', () => {
    const parsed = parseFileLinkLocation('app.ts:12:4')
    expect(parsed).toEqual({ pathText: 'app.ts', line: 12, column: 4 })
    expect(resolveTerminalFileLink(
      { ...parsed!, startIndex: 0, endIndex: 9, displayText: 'app.ts:12:4' },
      { worktreePath: '/work/proj', sessionCwd: 'src/ui' },
    )).toEqual({
      absolutePath: '/work/proj/src/ui/app.ts',
      relativePath: 'src/ui/app.ts',
      line: 12,
      column: 4,
    })
  })

  it('maps absolute worktree files to relative paths and rejects outside paths', () => {
    const inside = {
      pathText: '/work/proj/src/a.ts',
      line: null,
      column: null,
      startIndex: 0,
      endIndex: 20,
      displayText: '/work/proj/src/a.ts',
    }
    expect(resolveTerminalFileLink(inside, { worktreePath: '/work/proj' })).toEqual({
      absolutePath: '/work/proj/src/a.ts',
      relativePath: 'src/a.ts',
      line: null,
      column: null,
    })
    expect(resolveTerminalFileLink(
      { ...inside, pathText: '/etc/passwd' },
      { worktreePath: '/work/proj' },
    )).toBeNull()
    expect(resolveTerminalFileLink(
      { ...inside, pathText: '../../outside.ts' },
      { worktreePath: '/work/proj', sessionCwd: 'src' },
    )).toBeNull()
  })

  it('handles Windows paths case-insensitively inside the worktree', () => {
    const parsed = parseFileLinkLocation('C:\\Work\\Proj\\Src\\A.ts:7')
    expect(parsed).toEqual({ pathText: 'C:\\Work\\Proj\\Src\\A.ts', line: 7, column: null })
    expect(resolveTerminalFileLink(
      { ...parsed!, startIndex: 0, endIndex: 26, displayText: 'C:\\Work\\Proj\\Src\\A.ts:7' },
      { worktreePath: 'c:\\work\\proj' },
    )).toEqual({
      absolutePath: 'C:/Work/Proj/Src/A.ts',
      relativePath: 'Src/A.ts',
      line: 7,
      column: null,
    })
  })

  it('parses file URIs with line fragments and trailing locations', () => {
    expect(parseFileUriLink('file:///work/proj/a.ts#L10C2')).toMatchObject({
      pathText: '/work/proj/a.ts',
      line: 10,
      column: 2,
    })
    expect(parseFileUriLink('file:///C:/work/proj/a.ts:4')).toMatchObject({
      pathText: 'C:/work/proj/a.ts',
      line: 4,
      column: null,
    })
  })
})
