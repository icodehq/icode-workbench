import { describe, expect, it } from 'vitest'
import { absolutePathOf, ancestorsOf, parentPathOf } from './file-paths'

describe('file paths', () => {
  it('joins worktree roots with the host separator', () => {
    expect(absolutePathOf('/home/me/repo', 'src/main.ts')).toBe('/home/me/repo/src/main.ts')
    expect(absolutePathOf('/home/me/repo/', 'src')).toBe('/home/me/repo/src')
    expect(absolutePathOf('/', 'src/main.ts')).toBe('/src/main.ts')
    expect(absolutePathOf('C:\\repo', 'src/main.ts')).toBe('C:\\repo\\src\\main.ts')
    expect(absolutePathOf('C:\\', 'src')).toBe('C:\\src')
    expect(absolutePathOf('\\\\server\\share', 'a/b')).toBe('\\\\server\\share\\a\\b')
  })

  it('finds parents and ancestors', () => {
    expect(parentPathOf('src/components/Button.tsx')).toBe('src/components')
    expect(parentPathOf('README.md')).toBe('')
    expect(ancestorsOf('src/components/Button.tsx')).toEqual(['src', 'src/components'])
  })
})
