import { describe, expect, it } from 'vitest'

import { workspaceRelativePath } from './file-path'

describe('workspaceRelativePath', () => {
  it('shortens absolute paths inside the workspace root', () => {
    expect(workspaceRelativePath(
      '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de/src/a.ts',
      '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de',
    )).toBe('src/a.ts')
    expect(workspaceRelativePath(
      '/work/proj/src/a.ts',
      '/work/proj/',
    )).toBe('src/a.ts')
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
