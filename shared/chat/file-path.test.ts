import { describe, expect, it } from 'vitest'

import {
  describeChatPath,
  shortenDirectory,
  splitDisplayPath,
  workspaceRelativePath,
} from './file-path'

describe('describeChatPath', () => {
  it('shortens absolute POSIX paths inside the workspace root', () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const display = describeChatPath(`${root}/shared/session/rows/ChatFileRow.tsx`, root)
    expect(display).toMatchObject({
      rawPath: `${root}/shared/session/rows/ChatFileRow.tsx`,
      displayPath: 'shared/session/rows/ChatFileRow.tsx',
      directory: 'shared/session/rows/',
      name: 'ChatFileRow.tsx',
      outsideWorkspace: false,
      shortened: false,
      relativePath: 'shared/session/rows/ChatFileRow.tsx',
      absolutePath: `${root}/shared/session/rows/ChatFileRow.tsx`,
    })
    expect(display.matchKey).toBe('rel:shared/session/rows/ChatFileRow.tsx')
  })

  it('handles trailing slashes, dot segments, and escaped relative paths', () => {
    const root = '/work/proj'
    expect(describeChatPath('/work/proj/src/../lib/a.ts', root)).toMatchObject({
      displayPath: 'lib/a.ts',
      directory: 'lib/',
      name: 'a.ts',
    })
    expect(describeChatPath('/work/proj/src/dir/', root)).toMatchObject({
      displayPath: 'src/dir/',
      directory: 'src/dir/',
      name: '',
    })
    expect(describeChatPath('./src/./../lib/a.ts', root)).toMatchObject({
      displayPath: 'lib/a.ts',
      absolutePath: '/work/proj/lib/a.ts',
    })
    expect(describeChatPath('../other/a.ts', root)).toMatchObject({
      displayPath: '…/work/other/a.ts',
      outsideWorkspace: true,
      absolutePath: '/work/other/a.ts',
    })
  })

  it('does not treat a prefix-similar sibling as inside the root', () => {
    const display = describeChatPath('/work/project2/a.ts', '/work/project')
    expect(display).toMatchObject({
      displayPath: '…/work/project2/a.ts',
      outsideWorkspace: true,
      relativePath: null,
      absolutePath: '/work/project2/a.ts',
    })
  })

  it('shows home-relative paths for outside files under the user home', () => {
    const root = '/home/olive/.icode/worktrees/repo/wt'
    const display = describeChatPath('/home/olive/Desktop/notes/plan.md', root)
    expect(display).toMatchObject({
      displayPath: '~/Desktop/notes/plan.md',
      directory: '~/Desktop/notes/',
      name: 'plan.md',
      outsideWorkspace: true,
      shortened: true,
      homeRelativePath: 'Desktop/notes/plan.md',
      absolutePath: '/home/olive/Desktop/notes/plan.md',
    })
  })

  it('uses a tail fallback for outside files that are not under home', () => {
    const display = describeChatPath('/mnt/data/team/archive/2026/report.csv', '/work/proj')
    expect(display).toMatchObject({
      displayPath: '…/archive/2026/report.csv',
      directory: '…/archive/2026/',
      name: 'report.csv',
      outsideWorkspace: true,
      shortened: true,
      absolutePath: '/mnt/data/team/archive/2026/report.csv',
    })
  })

  it('uses a tail fallback when the workspace root is missing', () => {
    const raw = '/home/olive/.icode/worktrees/f0914a6e/repo/wt/shared/session/rows/ChatFileRow.tsx'
    expect(describeChatPath(raw, undefined)).toMatchObject({
      displayPath: '…/session/rows/ChatFileRow.tsx',
      directory: '…/session/rows/',
      name: 'ChatFileRow.tsx',
      outsideWorkspace: false,
      shortened: true,
      absolutePath: raw,
    })
    expect(describeChatPath('src/a.ts', undefined)).toMatchObject({
      displayPath: 'src/a.ts',
      shortened: false,
      relativePath: 'src/a.ts',
      absolutePath: null,
    })
  })

  it('normalizes Windows drives, backslashes, and case', () => {
    const display = describeChatPath('C:\\Work\\Proj\\src\\a.ts', 'c:\\work\\proj')
    expect(display).toMatchObject({
      displayPath: 'src/a.ts',
      directory: 'src/',
      name: 'a.ts',
      outsideWorkspace: false,
      absolutePath: 'C:/Work/Proj/src/a.ts',
    })
    expect(describeChatPath('C:\\Users\\Olive\\notes\\a.md', 'C:\\work\\proj')).toMatchObject({
      displayPath: '~/notes/a.md',
      outsideWorkspace: true,
      homeRelativePath: 'notes/a.md',
    })
  })

  it('normalizes UNC paths and keeps Windows display separators as slashes', () => {
    const display = describeChatPath('\\\\server\\share\\proj\\src\\a.ts', '//server/share/proj/')
    expect(display).toMatchObject({
      displayPath: 'src/a.ts',
      name: 'a.ts',
      outsideWorkspace: false,
      absolutePath: '//server/share/proj/src/a.ts',
    })
  })

  it('matches absolute and relative events for the same workspace file', () => {
    const root = '/work/proj'
    const absolute = describeChatPath('/work/proj/src/a.ts', root)
    const relative = describeChatPath('./src/../src/a.ts', root)
    expect(absolute.matchKey).toBe(relative.matchKey)
  })
})

describe('splitDisplayPath', () => {
  it('splits directory and file name', () => {
    expect(splitDisplayPath('src/a.ts')).toEqual({ directory: 'src/', name: 'a.ts' })
    expect(splitDisplayPath('a.ts')).toEqual({ directory: '', name: 'a.ts' })
    expect(splitDisplayPath('…/rows/')).toEqual({ directory: '…/rows/', name: '' })
  })
})

describe('shortenDirectory', () => {
  it('leaves short directories unchanged', () => {
    expect(shortenDirectory('src/', 30)).toBe('src/')
    expect(shortenDirectory('', 10)).toBe('')
  })

  it('omits the middle of a long directory and keeps its start and end', () => {
    expect(shortenDirectory('shared/session/chat/transcript/rows/', 18)).toBe('shared/…/rows/')
    expect(shortenDirectory('shared/session/chat/transcript/rows/', 25)).toBe('shared/…/transcript/rows/')
  })

  it('middle-ellipsizes a single long directory segment', () => {
    const shortened = shortenDirectory('verylongdirectoryname/', 10)
    expect(shortened).toBe('very…name/')
    expect(shortened.length).toBeLessThanOrEqual(10)
  })

  it('handles already-shortened prefixes without duplicating the ellipsis', () => {
    expect(shortenDirectory('…/archive/2026/', 12)).toBe('…/2026/')
  })

  it('keeps a minimal ellipsis when the budget is too small for a segment', () => {
    expect(shortenDirectory('shared/session/rows/', 4)).toBe('…/')
  })
})

describe('workspaceRelativePath', () => {
  it('shortens absolute paths inside the workspace root', () => {
    expect(workspaceRelativePath(
      '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de/src/a.ts',
      '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de',
    )).toBe('src/a.ts')
    expect(workspaceRelativePath('/work/proj/src/a.ts', '/work/proj/')).toBe('src/a.ts')
  })

  it('leaves relative and outside paths unchanged', () => {
    expect(workspaceRelativePath('src/a.ts', '/work/proj')).toBe('src/a.ts')
    expect(workspaceRelativePath('/etc/passwd', '/work/proj')).toBe('/etc/passwd')
    expect(workspaceRelativePath('/work/project2/a.ts', '/work/project')).toBe('/work/project2/a.ts')
    expect(workspaceRelativePath('/work/proj', '/work/proj')).toBe('/work/proj')
  })

  it('handles Windows paths case-insensitively', () => {
    expect(workspaceRelativePath(
      'C:\\Work\\Proj\\Src\\A.ts',
      'c:\\work\\proj',
    )).toBe('Src/A.ts')
    expect(workspaceRelativePath('D:\\other\\a.ts', 'C:\\work\\proj')).toBe('D:\\other\\a.ts')
  })

  it('returns the path unchanged without a workspace root', () => {
    expect(workspaceRelativePath('/work/proj/src/a.ts', undefined)).toBe('/work/proj/src/a.ts')
    expect(workspaceRelativePath('/work/proj/src/a.ts', '')).toBe('/work/proj/src/a.ts')
  })
})
