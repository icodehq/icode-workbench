import type { ITheme, Terminal } from '@xterm/xterm'

/**
 * xterm needs concrete colours; it cannot read the app's CSS variables. These
 * palettes mirror the desktop terminal and the Web canvas tokens:
 * light #FAFAFA, dark #212121.
 */
export const TERMINAL_THEMES: Record<'light' | 'dark', ITheme> = {
  light: {
    background: '#FAFAFA',
    foreground: '#1F2328',
    cursor: '#2F62D8',
    cursorAccent: '#FAFAFA',
    selectionBackground: 'rgba(47, 98, 216, 0.22)',
    selectionInactiveBackground: 'rgba(47, 98, 216, 0.1)',
    black: '#1F2328',
    red: '#B9372A',
    green: '#116329',
    yellow: '#7A4F00',
    blue: '#0550AE',
    magenta: '#8250DF',
    cyan: '#1B7C83',
    white: '#383A42',
    brightBlack: '#4A4F57',
    brightRed: '#A40E26',
    brightGreen: '#1A7F37',
    brightYellow: '#633C01',
    brightBlue: '#0550AE',
    brightMagenta: '#6639BA',
    brightCyan: '#0A6C74',
    brightWhite: '#1F2328',
  },
  dark: {
    background: '#212121',
    foreground: '#E6E6E8',
    cursor: '#7D8CFF',
    cursorAccent: '#212121',
    selectionBackground: 'rgba(125, 140, 255, 0.28)',
    selectionInactiveBackground: 'rgba(125, 140, 255, 0.14)',
    black: '#212121',
    red: '#F85149',
    green: '#3FB950',
    yellow: '#D29922',
    blue: '#7D8CFF',
    magenta: '#C678DD',
    cyan: '#56B6C2',
    white: '#E6E6E8',
    brightBlack: '#94949B',
    brightRed: '#FF7B72',
    brightGreen: '#56D364',
    brightYellow: '#E3B341',
    brightBlue: '#A5C8FF',
    brightMagenta: '#E2C5FF',
    brightCyan: '#76E3EA',
    brightWhite: '#F5F5F7',
  },
}

export const TERMINAL_MINIMUM_CONTRAST: Record<'light' | 'dark', number> = {
  light: 4.5,
  dark: 1,
}

export function prefersLight(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches
}

export function terminalThemeOptions(light: boolean): {
  theme: ITheme
  minimumContrastRatio: number
} {
  const name = light ? 'light' : 'dark'
  return {
    theme: { ...TERMINAL_THEMES[name] },
    minimumContrastRatio: TERMINAL_MINIMUM_CONTRAST[name],
  }
}

/** Re-themes an open terminal without touching its buffer. */
export function applyTerminalTheme(term: Terminal, light: boolean): void {
  const options = terminalThemeOptions(light)
  term.options.minimumContrastRatio = options.minimumContrastRatio
  term.options.theme = options.theme
}
