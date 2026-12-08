import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getLocale, setLocale, toggleLocale, translate } from './index'

describe('i18n', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setLocale('en')
  })

  afterEach(() => {
    setLocale('en')
  })

  it('falls back to the English source string', () => {
    expect(getLocale()).toBe('en')
    expect(translate('Save')).toBe('Save')
    expect(translate('Untranslated source')).toBe('Untranslated source')
  })

  it('switches to Chinese and interpolates parameters', () => {
    setLocale('zh-CN')
    expect(getLocale()).toBe('zh-CN')
    expect(translate('Save')).toBe('保存')
    expect(translate('{path} has unsaved changes.', { path: 'a.ts' })).toBe('a.ts 有未保存的更改。')
    expect(translate('Missing key')).toBe('Missing key')
  })

  it('toggles between the two shipped languages', () => {
    expect(getLocale()).toBe('en')
    toggleLocale()
    expect(getLocale()).toBe('zh-CN')
    toggleLocale()
    expect(getLocale()).toBe('en')
  })
})
