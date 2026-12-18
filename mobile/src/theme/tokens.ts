export interface ThemeColors {
  dark: boolean
  canvas: string
  panel: string
  raised: string
  surface: string
  border: string
  borderStrong: string
  text: string
  muted: string
  faint: string
  accent: string
  onAccent: string
  green: string
  greenSoft: string
  red: string
  redSoft: string
  orange: string
  orangeSoft: string
  blue: string
  termBg: string
  termText: string
  termMuted: string
  termLine: string
}

export const lightTheme: ThemeColors = {
  dark: false,
  canvas: '#fafafa',
  panel: '#ffffff',
  raised: '#f4f4f4',
  surface: '#f4f4f4',
  border: '#eaeaea',
  borderStrong: '#d4d4d4',
  text: '#000000',
  muted: '#666666',
  faint: '#999999',
  accent: '#000000',
  onAccent: '#ffffff',
  green: '#067a46',
  greenSoft: '#e6f6ec',
  red: '#c50000',
  redSoft: '#fdeaea',
  orange: '#b45309',
  orangeSoft: '#fff4e0',
  blue: '#0068d6',
  termBg: '#0a0a0a',
  termText: '#e6edf3',
  termMuted: '#8b949e',
  termLine: '#1f1f1f',
}

export const darkTheme: ThemeColors = {
  dark: true,
  canvas: '#000000',
  panel: '#0a0a0a',
  raised: '#1a1a1a',
  surface: '#1a1a1a',
  border: '#2e2e2e',
  borderStrong: '#444444',
  text: '#ededed',
  muted: '#888888',
  faint: '#666666',
  accent: '#ededed',
  onAccent: '#000000',
  green: '#3fb950',
  greenSoft: '#0f2a18',
  red: '#f85149',
  redSoft: '#2a1416',
  orange: '#d29922',
  orangeSoft: '#2a2113',
  blue: '#52a8ff',
  termBg: '#0a0a0a',
  termText: '#e6edf3',
  termMuted: '#8b949e',
  termLine: '#1f1f1f',
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
}
