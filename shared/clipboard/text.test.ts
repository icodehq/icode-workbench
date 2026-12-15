import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH,
  toCodeClipboardText,
  writeClipboardText,
} from './text'

describe('clipboard text helpers', () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, 'icodeShell')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    })
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'icodeShell')
    vi.restoreAllMocks()
  })

  it('converts code line endings on Windows within the size cap', () => {
    expect(toCodeClipboardText('a\nb\r\nc', true)).toBe('a\r\nb\r\nc')
    expect(toCodeClipboardText('a\nb', false)).toBe('a\nb')
    const large = 'a\n'.repeat(Math.ceil(CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH / 2) + 1)
    expect(toCodeClipboardText(large, true)).toBe(large)
  })

  it('prefers the desktop shell clipboard and falls back to navigator', async () => {
    const shellWrite = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'win32', clipboard: { writeText: shellWrite } },
    })
    await writeClipboardText('one\ntwo', { code: true })
    expect(shellWrite).toHaveBeenCalledWith('one\r\ntwo')
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()

    Reflect.deleteProperty(window, 'icodeShell')
    await writeClipboardText('plain')
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('plain')
  })

  it('reports shell rejection and unavailable clipboard', async () => {
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { clipboard: { writeText: vi.fn(async () => false) } },
    })
    await expect(writeClipboardText('x')).rejects.toThrow('rejected')
    Reflect.deleteProperty(window, 'icodeShell')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    await expect(writeClipboardText('x')).rejects.toThrow('unavailable')
  })
})
