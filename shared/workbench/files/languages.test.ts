import { describe, expect, it } from 'vitest'
import { languageForPath } from '@shared/workbench/files/languages'

describe('languageForPath', () => {
  it('maps the common source extensions to Monaco languages', () => {
    expect(languageForPath('src/main.ts')).toBe('typescript')
    expect(languageForPath('src/App.tsx')).toBe('typescript')
    expect(languageForPath('server/main.go')).toBe('go')
    expect(languageForPath('styles/app.css')).toBe('css')
    expect(languageForPath('config.yml')).toBe('yaml')
    expect(languageForPath('README.md')).toBe('markdown')
  })

  it('recognizes extension-less file names and falls back to plain text', () => {
    expect(languageForPath('Dockerfile')).toBe('dockerfile')
    expect(languageForPath('apps/Makefile')).toBe('makefile')
    expect(languageForPath('LICENSE')).toBe('plaintext')
    expect(languageForPath('notes.unknown')).toBe('plaintext')
  })
})
