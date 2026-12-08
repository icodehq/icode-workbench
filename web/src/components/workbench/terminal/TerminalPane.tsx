import { useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { SessionState } from '@shared/client/types/session'
import { translate as tr } from '../../../i18n'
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
  /**
   * Lets the mobile key bar send bytes and put focus (and the soft keyboard)
   * on the terminal itself. The callback receives null when it detaches.
   */
  onInputReady?: (handle: TerminalInputHandle | null) => void
  /** 'none' | 'requesting' | 'held' | 'denied' as the input lease changes. */
  onInputStateChange?: (input: TerminalStatus['input']) => void
  /** Desktop keeps xterm focused on attach; phones should wait for a tap. */
  autoFocus?: boolean
}

export interface TerminalInputHandle {
  send: (data: string) => boolean
  focus: () => void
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
        return { tone: 'warning', text: tr('Session is starting. Try again shortly.'), alert: true }
      case 'terminal_unavailable':
        return { tone: 'warning', text: tr('The terminal is not available for this session.'), alert: true }
      case 'host_offline':
        return { tone: 'danger', text: tr('The host is offline.'), alert: true }
      case 'host_timeout':
        return { tone: 'danger', text: tr('The host did not respond.'), alert: true }
      case 'session_not_found':
        return { tone: 'danger', text: tr('The session no longer exists.'), alert: true }
      default:
        return {
          tone: 'danger',
          text: status.message ?? tr('Unable to attach to the terminal.'),
          alert: true,
        }
    }
  }
  if (status.phase === 'disconnected') {
    return {
      tone: 'warning',
      text: status.message ?? tr('Connection closed.'),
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
    return { tone: 'danger', text: tr('Session failed.') }
  }
  if (status.sessionState === 'unavailable') {
    return { tone: 'warning', text: tr('Session unavailable.') }
  }
  if (status.exitKnown && status.exitCode !== null && status.exitCode > 0 && !status.exitRequested) {
    return { tone: 'muted', text: tr('Session stopped (exit {code}).', { code: status.exitCode ?? '' }) }
  }
  return { tone: 'muted', text: tr('Session stopped.') }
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
    notices.push({ tone: 'warning', text: tr('Earlier output was truncated.') })
  }
  if (status.laggedBytes > 0) {
    notices.push({
      tone: 'warning',
      text: tr('Output dropped ({bytes} bytes).', { bytes: status.laggedBytes.toLocaleString() }),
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
  onInputReady,
  onInputStateChange,
  autoFocus = true,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const controllerRef = useRef<TerminalController | null>(null)
  const visibleRef = useRef(visible)
  const onSessionStateRef = useRef(onSessionState)
  const onInputReadyRef = useRef(onInputReady)
  const onInputStateChangeRef = useRef(onInputStateChange)
  const autoFocusRef = useRef(autoFocus)
  const [status, setStatus] = useState<TerminalStatus | null>(null)
  const [narrow, setNarrow] = useState(false)

  useEffect(() => {
    onSessionStateRef.current = onSessionState
    onInputReadyRef.current = onInputReady
    onInputStateChangeRef.current = onInputStateChange
    autoFocusRef.current = autoFocus
  }, [autoFocus, onInputReady, onInputStateChange, onSessionState])

  useEffect(() => {
    visibleRef.current = visible
    if (!visible) {
      controllerRef.current?.releaseControl()
      return
    }
    fitRef.current?.()
    controllerRef.current?.requestControl(false)
  }, [visible])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const host = container

    let disposed = false
    let frame: number | null = null
    let resizeTimer: number | null = null
    let observer: ResizeObserver | null = null
    let media: MediaQueryList | null = null
    let mediaCleanup: (() => void) | null = null
    let snapshotScrolled = false
    let attachedDims: { cols: number; rows: number } | null = null
    let controlHeld = false
    let attachSeen = false
    let controller: TerminalController | null = null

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
      if (controlHeld) {
        // The input holder owns the shared grid: fit to the pane and report
        // the settled size to the host.
        setNarrow(false)
        try {
          fitAddon.fit()
        } catch {
          // xterm can reject a fit while the element is being laid out.
        }
        scheduleResize()
        return
      }
      if (attachedDims) {
        const proposed = fitAddon.proposeDimensions()
        if (!proposed) return
        if (proposed.cols < attachedDims.cols || proposed.rows < attachedDims.rows) {
          // Without the lease this viewer must not resize the shared PTY.
          // Keep the host's grid and tell the user when the pane is too small.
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

    function scheduleResize(): void {
      if (disposed || !controlHeld || !visibleRef.current) return
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null
        if (disposed || !controlHeld || !visibleRef.current || controller === null) return
        if (term.cols <= 0 || term.rows <= 0) return
        if (
          attachedDims !== null
          && term.cols === attachedDims.cols
          && term.rows === attachedDims.rows
        ) {
          return
        }
        if (controller.resize(term.cols, term.rows)) {
          attachedDims = { cols: term.cols, rows: term.rows }
        }
      }, 120)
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

    controller = new TerminalController({
      hostId,
      sessionId,
      onData: (bytes) => {
        if (!disposed) term.write(bytes)
      },
      onStatus: (next) => {
        if (disposed) return
        const held = next.input === 'held'
        const gained = held && !controlHeld
        const lost = !held && controlHeld
        controlHeld = held
        term.options.disableStdin = !held
        term.options.cursorBlink = held
        if (gained && visibleRef.current) {
          if (autoFocusRef.current) term.focus()
          scheduleFit()
        }
        if (lost) term.blur()
        setStatus(next)
        onInputStateChangeRef.current?.(next.input)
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
        if (next.phase === 'attached' && !attachSeen) {
          attachSeen = true
          if (
            next.input === 'none'
            && visibleRef.current
            && next.sessionState !== 'exited'
            && next.sessionState !== 'failed'
            && next.sessionState !== 'unavailable'
          ) {
            controller?.requestControl(false)
          }
        }
      },
    })
    controllerRef.current = controller
    term.onData((data) => controller?.sendInput(data))
    onInputReadyRef.current?.({
      send: (data) => controller?.sendInput(data) ?? false,
      focus: () => term.focus(),
    })

    controller.start()
    scheduleFit()

    return () => {
      disposed = true
      if (frame !== null) cancelAnimationFrame(frame)
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      controllerRef.current = null
      onInputReadyRef.current?.(null)
      controller?.releaseControl()
      controller?.dispose()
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
      text: tr('This terminal is {cols}×{rows}; scroll to see all output.', { cols: status.cols, rows: status.rows }),
    })
  }
  const connecting = status === null || status.phase === 'connecting'

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas"
      role="group"
      aria-label={tr('Terminal for {title}', { title })}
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
      {status?.input === 'denied'
        && (status.phase === 'attached' || status.phase === 'streaming') ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-[11px] text-warning"
        >
          <span className="min-w-0">
            Another client is typing in this terminal.
          </span>
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-warning transition-colors hover:bg-warning/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-warning active:scale-[0.98] motion-reduce:active:scale-100"
            onClick={() => controllerRef.current?.requestControl(true)}
          >
            Take over
          </button>
        </div>
      ) : null}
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
