import type { ITheme, Terminal } from '@xterm/xterm'

/**
 * xterm needs concrete colours; it cannot read the app's CSS variables.
 *
 * The terminal follows the workbench theme: a light terminal on the light
 * surface, and a dark terminal on the near-black surface. The palettes use
 * the same GitHub-derived ANSI colours in both modes so output stays legible.
 */
export const TERMINAL_THEMES: Record<'light' | 'dark', ITheme> = {
  light: {
    background: '#FAFAFA',
    foreground: '#1F2328',
    cursor: '#000000',
    cursorAccent: '#FAFAFA',
    selectionBackground: 'rgba(0, 0, 0, 0.12)',
    selectionInactiveBackground: 'rgba(0, 0, 0, 0.06)',
    black: '#24292F',
    red: '#CF222E',
    green: '#116329',
    yellow: '#4D2D00',
    blue: '#0969DA',
    magenta: '#8250DF',
    cyan: '#1B7C83',
    white: '#6E7781',
    brightBlack: '#57606A',
    brightRed: '#A40E26',
    brightGreen: '#1A7F37',
    brightYellow: '#633C01',
    brightBlue: '#0550AE',
    brightMagenta: '#6639BA',
    brightCyan: '#0A6C74',
    brightWhite: '#1F2328',
  },
  dark: {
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

/**
 * The app's explicit theme wins over the OS preference. The desktop settings
 * write `data-theme`; the web may do the same when it gains a theme switch.
 */
export function appPrefersLight(): boolean {
  if (typeof document !== 'undefined') {
    const theme = document.documentElement.dataset.theme
    if (theme === 'light') return true
    if (theme === 'dark') return false
  }
  return prefersLight()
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
