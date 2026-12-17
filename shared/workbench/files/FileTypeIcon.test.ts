import { describe, expect, it } from 'vitest'
import { fileIconCategory } from './FileTypeIcon'

describe('fileIconCategory', () => {
  it('classifies common preview and source formats', () => {
    expect(fileIconCategory('src/App.tsx')).toBe('code')
    expect(fileIconCategory('docs/readme.MD')).toBe('text')
    expect(fileIconCategory('data/report.xlsx')).toBe('sheet')
    expect(fileIconCategory('slides/deck.pptx')).toBe('slides')
    expect(fileIconCategory('assets/logo.svg')).toBe('image')
    expect(fileIconCategory('clips/demo.mp4')).toBe('video')
    expect(fileIconCategory('build.tar.gz')).toBe('archive')
    expect(fileIconCategory('Dockerfile')).toBe('config')
    expect(fileIconCategory('package.json')).toBe('json')
    expect(fileIconCategory('secrets/signing.key')).toBe('key')
    expect(fileIconCategory('LICENSE')).toBe('file')
  })

  it('handles dotted directories and dotfiles', () => {
    expect(fileIconCategory('dir.with.dots/file')).toBe('file')
    expect(fileIconCategory('.env')).toBe('config')
    expect(fileIconCategory('C:\\repo\\styles.css')).toBe('code')
  })
})
