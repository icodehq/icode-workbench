import type { ITheme, Terminal } from '@xterm/xterm'

/**
 * xterm needs concrete colours; it cannot read the app's CSS variables.
 *
 * The workbench uses a dark terminal in both app themes. The light Vercel
 * chrome frames it like a code block, so the terminal keeps its own dark
 * GitHub palette instead of inheriting the page surface.
 */
const TERMINAL_THEME: ITheme = {
  background: '#0A0A0A',
  foreground: '#E6EDF3',
  cursor: '#E6EDF3',
  cursorAccent: '#0A0A0A',
  selectionBackground: '#264F78',
  selectionInactiveBackground: 'rgba(38, 79, 120, 0.45)',
  black: '#484F58',
  red: '#FF7B72',
  green: '#7EE787',
  yellow: '#D29922',
  blue: '#58A6FF',
  magenta: '#BC8CFF',
  cyan: '#39C5CF',
  white: '#B1BAC4',
  brightBlack: '#6E7681',
  brightRed: '#FFA198',
  brightGreen: '#56D364',
  brightYellow: '#E3B341',
  brightBlue: '#79C0FF',
  brightMagenta: '#D2A8FF',
  brightCyan: '#56D4DD',
  brightWhite: '#F0F6FC',
}

export const TERMINAL_THEMES: Record<'light' | 'dark', ITheme> = {
  light: { ...TERMINAL_THEME },
  dark: { ...TERMINAL_THEME },
}

export const TERMINAL_MINIMUM_CONTRAST: Record<'light' | 'dark', number> = {
  light: 1,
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
