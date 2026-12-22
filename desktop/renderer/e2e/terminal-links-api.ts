import type { Terminal } from '@xterm/xterm'

export type TerminalLinksCapture = {
  ready: boolean
  opened: string[]
  fileOpened: Array<{
    relativePath: string
    absolutePath: string | null
    line: number | null
    column: number | null
  }>
  requests: Array<{ kind: string; destination: string; actions: string[] }>
  copied: string[]
  tooltip: string | null
  data: string[]
}

export type TerminalLinksApi = {
  term: Terminal
  capture: TerminalLinksCapture
}
