import { describe, expect, it } from 'vitest'
import { folderIncludePattern } from './search-scope'

describe('folderIncludePattern', () => {
  it('builds an include glob for a folder', () => {
    expect(folderIncludePattern('src/components')).toBe('src/components/**')
    expect(folderIncludePattern('/src/components/')).toBe('src/components/**')
    expect(folderIncludePattern('')).toBe('**')
    expect(folderIncludePattern('/')).toBe('**')
  })
})
