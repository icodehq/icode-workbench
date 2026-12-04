import { useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { SessionState } from '../../../types/session'
import {
  TerminalController,
  type TerminalStatus,
} from './terminal-controller'
import { applyTerminalTheme, prefersLight, terminalThemeOptions } from './theme'
import '@xterm/xterm/css/xterm.css'

interface TerminalPaneProps {
  hostId: string
  sessionId: string
  title: string
  visible: boolean
  onSessionState?: (state: SessionState) => void
}

type NoticeTone = 'muted' | 'warning' | 'danger'

interface Notice {
  tone: NoticeTone
  text: string
  alert?: boolean
}

const TERMINAL_FONT = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

function errorNotice(status: TerminalStatus): Notice | null {
  if (status.phase === 'error') {
    switch (status.code) {
      case 'session_starting':
        return { tone: 'warning', text: 'Session is starting. Try again shortly.', alert: true }
      case 'terminal_unavailable':
        return { tone: 'warning', text: 'The terminal is not available for this session.', alert: true }
      case 'host_offline':
        return { tone: 'danger', text: 'The host is offline.', alert: true }
      case 'host_timeout':
        return { tone: 'danger', text: 'The host did not respond.', alert: true }
      case 'session_not_found':
        return { tone: 'danger', text: 'The session no longer exists.', alert: true }
      default:
        return {
          tone: 'danger',
          text: status.message ?? 'Unable to attach to the terminal.',
          alert: true,
        }
    }
  }
  if (status.phase === 'disconnected') {
    return {
      tone: 'warning',
      text: status.message ?? 'Connection closed.',
      alert: true,
    }
  }
  return null
}

function endedNotice(status: TerminalStatus): Notice | null {
  const ended = status.phase === 'ended'
    || status.sessionState === 'exited'
    || status.sessionState === 'failed'
    || status.sessionState === 'unavailable'
  if (!ended || status.phase === 'error' || status.phase === 'disconnected') {
    return null
  }
  if (status.sessionState === 'failed') {
    return { tone: 'danger', text: 'Session failed.' }
  }
  if (status.sessionState === 'unavailable') {
    return { tone: 'warning', text: 'Session unavailable.' }
  }
  if (status.exitKnown && status.exitCode !== null && status.exitCode > 0 && !status.exitRequested) {
    return { tone: 'muted', text: `Session stopped (exit ${status.exitCode}).` }
  }
  return { tone: 'muted', text: 'Session stopped.' }
}

function noticesFor(status: TerminalStatus | null): Notice[] {
  if (!status) return []
  const notices: Notice[] = []
  const error = errorNotice(status)
  if (error) {
    notices.push(error)
  } else {
    const ended = endedNotice(status)
    if (ended) notices.push(ended)
  }
  if (status.truncated) {
    notices.push({ tone: 'warning', text: 'Earlier output was truncated.' })
  }
  if (status.laggedBytes > 0) {
    notices.push({
      tone: 'warning',
      text: `Output dropped (${status.laggedBytes.toLocaleString()} bytes).`,
    })
  }
  return notices
}

function noticeClass(tone: NoticeTone): string {
  if (tone === 'danger') return 'text-danger'
  if (tone === 'warning') return 'text-warning'
  return 'text-muted'
}

export function TerminalPane({
  hostId,
  sessionId,
  title,
  visible,
  onSessionState,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const visibleRef = useRef(visible)
  const onSessionStateRef = useRef(onSessionState)
  const [status, setStatus] = useState<TerminalStatus | null>(null)
  const [narrow, setNarrow] = useState(false)

  useEffect(() => {
    onSessionStateRef.current = onSessionState
  }, [onSessionState])

  useEffect(() => {
    visibleRef.current = visible
    if (visible) fitRef.current?.()
  }, [visible])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const host = container

    let disposed = false
    let frame: number | null = null
    let observer: ResizeObserver | null = null
    let media: MediaQueryList | null = null
    let mediaCleanup: (() => void) | null = null
    let snapshotScrolled = false
    let attachedDims: { cols: number; rows: number } | null = null

    const themeOptions = terminalThemeOptions(prefersLight())
    const term = new Terminal({
      allowProposedApi: false,
      convertEol: false,
      cursorBlink: false,
      disableStdin: true,
      fontFamily: TERMINAL_FONT,
      fontSize: 12,
      lineHeight: 1.2,
      rightClickSelectsWord: false,
      scrollback: 5000,
      theme: themeOptions.theme,
      minimumContrastRatio: themeOptions.minimumContrastRatio,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(host)

    function fitNow(): void {
      if (disposed || !visibleRef.current) return
      if (host.clientWidth <= 0 || host.clientHeight <= 0) return
      if (attachedDims) {
        const proposed = fitAddon.proposeDimensions()
        if (!proposed) return
        if (proposed.cols < attachedDims.cols || proposed.rows < attachedDims.rows) {
          // A read-only viewer must not resize the shared PTY. Keep the
          // host's grid and tell the user when the pane is too small.
          if (term.cols !== attachedDims.cols || term.rows !== attachedDims.rows) {
            try {
              term.resize(attachedDims.cols, attachedDims.rows)
            } catch {
              // Ignore a resize against a disposing terminal.
            }
          }
          setNarrow(true)
          return
        }
      }
      setNarrow(false)
      try {
        fitAddon.fit()
      } catch {
        // xterm can reject a fit while the element is being laid out.
      }
    }

    function scheduleFit(): void {
      if (disposed) return
      if (typeof requestAnimationFrame !== 'function') {
        fitNow()
        return
      }
      if (frame !== null) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = null
        fitNow()
      })
    }

    fitRef.current = scheduleFit

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => scheduleFit())
      observer.observe(host)
    }

    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready
        .then(() => scheduleFit())
        .catch(() => {})
    }

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      media = window.matchMedia('(prefers-color-scheme: light)')
      const onTheme = () => applyTerminalTheme(term, media?.matches ?? false)
      media.addEventListener('change', onTheme)
      mediaCleanup = () => media?.removeEventListener('change', onTheme)
    }

    const controller = new TerminalController({
      hostId,
      sessionId,
      onData: (bytes) => {
        if (!disposed) term.write(bytes)
      },
      onStatus: (next) => {
        if (disposed) return
        setStatus(next)
        if (next.cols !== null && next.rows !== null && next.cols > 0 && next.rows > 0) {
          if (!attachedDims) {
            attachedDims = { cols: next.cols, rows: next.rows }
            try {
              term.resize(next.cols, next.rows)
            } catch {
              // Ignore a resize against a disposing terminal.
            }
            scheduleFit()
          }
        }
        if (next.sessionState) onSessionStateRef.current?.(next.sessionState)
        if (!snapshotScrolled && (next.phase === 'streaming' || next.phase === 'ended')) {
          snapshotScrolled = true
          term.scrollToBottom()
        }
      },
    })

    controller.start()
    scheduleFit()

    return () => {
      disposed = true
      controller.dispose()
      if (frame !== null) cancelAnimationFrame(frame)
      observer?.disconnect()
      mediaCleanup?.()
      media = null
      fitRef.current = null
      term.dispose()
    }
  }, [hostId, sessionId])

  const notices = noticesFor(status)
  if (narrow && status?.cols && status.rows) {
    notices.push({
      tone: 'muted',
      text: `This terminal is ${status.cols}×${status.rows}; scroll to see all output.`,
    })
  }
  const connecting = status === null || status.phase === 'connecting'

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas"
      role="group"
      aria-label={`Terminal for ${title}`}
    >
      {notices.map((notice, index) => (
        <div
          key={`${notice.text}-${index}`}
          role={notice.alert ? 'alert' : 'status'}
          className={`flex shrink-0 items-start gap-2 border-b border-line bg-panel px-3 py-1.5 text-[11px] leading-snug ${noticeClass(notice.tone)}`}
        >
          <span
            aria-hidden="true"
            className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-current"
          />
          <span className="min-w-0">{notice.text}</span>
        </div>
      ))}
      <div
        ref={containerRef}
        className={`min-h-0 flex-1 p-2 ${narrow ? 'terminal-host-scroll' : 'overflow-hidden'}`}
      />
      {connecting ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-canvas/80">
          <span className="rounded-md border border-line bg-panel px-2.5 py-1 text-[11px] text-muted">
            Connecting…
          </span>
        </div>
      ) : null}
    </div>
  )
}
