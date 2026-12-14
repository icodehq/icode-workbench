import { describe, expect, it } from 'vitest'
import { checkEntryName, nameSelectionRange } from '@shared/workbench/files/name-validation'

describe('checkEntryName', () => {
  it('rejects empty, whitespace, separators, dots, and duplicates', () => {
    expect(checkEntryName('').error).toContain('required')
    expect(checkEntryName('   ').error).toContain('whitespace')
    expect(checkEntryName('a/b').error).toContain('/')
    expect(checkEntryName('a\\b').error).toContain('/')
    expect(checkEntryName('..').error).not.toBeNull()
    expect(checkEntryName('a.ts', { siblings: ['a.ts'] }).error).toContain('exists')
    expect(checkEntryName('a.ts', { siblings: ['a.ts'], previousName: 'a.ts' }).error).toBeNull()
  })

  it('warns about leading or trailing spaces', () => {
    expect(checkEntryName(' a.ts').error).toBeNull()
    expect(checkEntryName(' a.ts').warning).toContain('spaces')
  })
})

describe('nameSelectionRange', () => {
  it('selects the basename before the extension for files', () => {
    expect(nameSelectionRange('main.test.ts', false)).toEqual([0, 9])
    expect(nameSelectionRange('README', false)).toEqual([0, 6])
  })

  it('selects the whole folder name', () => {
    expect(nameSelectionRange('src', true)).toEqual([0, 3])
  })
})
