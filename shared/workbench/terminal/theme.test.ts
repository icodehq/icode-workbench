import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_MINIMUM_CONTRAST,
  TERMINAL_THEMES,
  appPrefersLight,
  prefersLight,
  terminalThemeOptions,
} from '@shared/workbench/terminal/theme'

const ANSI_SLOTS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue',
  'brightMagenta', 'brightCyan', 'brightWhite',
] as const

describe('terminal theme', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('matches the web canvas and defines every ANSI slot', () => {
    expect(TERMINAL_THEMES.light.background).toBe('#FAFAFA')
    expect(TERMINAL_THEMES.dark.background).toBe('#0A0A0A')
    for (const slot of ANSI_SLOTS) {
      expect(TERMINAL_THEMES.light[slot], slot).toBeTruthy()
      expect(TERMINAL_THEMES.dark[slot], slot).toBeTruthy()
    }
    expect(TERMINAL_MINIMUM_CONTRAST).toEqual({ light: 4.5, dark: 1 })
  })

  it('returns fresh theme objects so xterm repaints', () => {
    const first = terminalThemeOptions(true)
    const second = terminalThemeOptions(true)

    expect(first).not.toBe(second)
    expect(first.theme).not.toBe(second.theme)
    expect(first.minimumContrastRatio).toBe(4.5)
    expect(terminalThemeOptions(false).minimumContrastRatio).toBe(1)
  })

  it('reads the platform light preference', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    expect(prefersLight()).toBe(true)
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect(prefersLight()).toBe(false)
  })

  it('prefers the explicit app theme over the OS preference', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    document.documentElement.dataset.theme = 'light'
    expect(appPrefersLight()).toBe(true)
    document.documentElement.dataset.theme = 'dark'
    expect(appPrefersLight()).toBe(false)
    delete document.documentElement.dataset.theme
    expect(appPrefersLight()).toBe(false)
  })
})
