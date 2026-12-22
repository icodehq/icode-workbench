import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Terminal } from '@xterm/xterm'
import { TerminalLinkPopover } from '@shared/terminal/TerminalLinkPopover'
import {
  installTerminalLinks,
  type TerminalLinkRequest,
} from '@shared/terminal/links/terminal-links'
import '@xterm/xterm/css/xterm.css'
import '../src/styles.css'
import './harness.css'
import type { TerminalLinksApi, TerminalLinksCapture } from './terminal-links-api'

type HarnessMode = 'normal' | 'tui'

function harnessMode(): HarnessMode {
  const mode = new URLSearchParams(window.location.search).get('mode')
  return mode === 'tui' ? 'tui' : 'normal'
}

const CONTENT = [
  'plain https://example.com/plain-link',
  '\u001b]8;;https://example.com/osc-link\u001b\\OSC link\u001b]8;;\u001b\\',
  '\u001b]8;;file:///work/proj/README.md#L3\u001b\\README file\u001b]8;;\u001b\\',
  '',
].join('\r\n')

function TerminalLinksHarness() {
  const hostRef = useRef<HTMLDivElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const [request, setRequest] = useState<TerminalLinkRequest | null>(null)
  const captureRef = useRef<TerminalLinksCapture>({
    ready: false,
    opened: [],
    fileOpened: [],
    requests: [],
    copied: [],
    tooltip: null,
    data: [],
  })
  const modeRef = useRef<HarnessMode>(harnessMode())

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const capture = captureRef.current
    const term = new Terminal({
      allowProposedApi: false,
      cols: 80,
      rows: 16,
      convertEol: true,
      cursorBlink: false,
      disableStdin: false,
      fontFamily: 'monospace',
      fontSize: 14,
      theme: { background: '#111111', foreground: '#eeeeee' },
    })
    termRef.current = term
    term.open(host)
    term.onData((data) => {
      capture.data.push(data)
    })
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key, vars) => {
        if (vars === undefined) return key
        return key.replace(/\{(\w+)\}/g, (match, name: string) => {
          const value = vars[name]
          return value === undefined ? match : String(value)
        })
      },
      getFileLinkContext: () => ({
        worktreeId: 'wt_e2e',
        worktreePath: '/work/proj',
        sessionCwd: '',
      }),
      openUrl: (url) => {
        capture.opened.push(url)
      },
      copyText: (text) => {
        capture.copied.push(text)
      },
      openFile: (target) => {
        capture.fileOpened.push({
          relativePath: target.relativePath,
          absolutePath: target.absolutePath,
          line: target.line,
          column: target.column,
        })
      },
      requestAction: (next) => {
        capture.requests.push({
          kind: next.kind,
          destination: next.destination,
          actions: next.actions.map((action) => action.key),
        })
        setRequest(next)
      },
      setTooltip: (text) => {
        capture.tooltip = text
        const element = tooltipRef.current
        if (element === null) return
        element.textContent = text ?? ''
        element.style.display = text === null ? 'none' : 'block'
      },
    })
    const api: TerminalLinksApi = { term, capture }
    ;(window as unknown as { __terminalLinks?: TerminalLinksApi }).__terminalLinks = api

    const init = modeRef.current === 'tui'
      ? '\u001b[?1049h\u001b[?1000h\u001b[?1006h\u001b[2J\u001b[H'
      : '\u001b[2J\u001b[H'
    term.write(init + CONTENT, () => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          capture.ready = true
        })
      })
    })

    return () => {
      links.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [])

  return (
    <div style={{ padding: 16 }} data-terminal-links-harness={modeRef.current}>
      <div ref={hostRef} data-terminal-host="" style={{ width: 720, height: 360 }} />
      <div
        ref={tooltipRef}
        data-link-tooltip=""
        style={{
          display: 'none',
          marginTop: 8,
          fontFamily: 'monospace',
          fontSize: 12,
        }}
      />
      <TerminalLinkPopover
        request={request}
        label="Link actions"
        onRun={(action) => {
          setRequest(null)
          termRef.current?.focus()
          action.run()
        }}
        onClose={() => setRequest(null)}
      />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<TerminalLinksHarness />)
