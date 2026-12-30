import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { Menu, type MenuAnchor, type MenuItem } from '../ui'
import { statFile } from '@shared/client/api/files'
import type { SessionState } from '@shared/client/types/session'
import { TerminalLinkPopover } from './TerminalLinkPopover'
import { installTerminalLinks, type TerminalLinkRequest, type TerminalLinks } from './links/terminal-links'
import type { ResolvedTerminalFileLink } from './links/file-link-paths'
import {
  TerminalController,
  type TerminalStatus,
} from './terminal-controller'
import { appPrefersLight, applyTerminalTheme, terminalThemeOptions } from './theme'
import '@xterm/xterm/css/xterm.css'

export type TerminalTranslate = (
  key: string,
  vars?: Record<string, string | number>,
) => string

const defaultTranslate: TerminalTranslate = (key, vars) => {
  if (!vars) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name]
    return value === undefined ? match : String(value)
  })
}

export interface TerminalPaneProps {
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
  /** Render the mobile shell's direct terminal input bar (Android WebView IME). */
  mobileInput?: boolean
  /** Keep the terminal palette dark regardless of the surrounding theme. */
  forceDark?: boolean
  /** Optional i18n adapter; defaults to the English source strings. */
  translate?: TerminalTranslate
  /** Origin used for ticket-only WebSocket URLs; defaults to the page. */
  socketOrigin?: string
  /** Report phase/code/exit detail so a session tab can offer lifecycle actions. */
  onStatusChange?: (status: TerminalStatus) => void
  /** Optional actions rendered in the first notice row. */
  noticeActions?: (status: TerminalStatus) => ReactNode
  /** Worktree owning the session, used to verify and open terminal file links. */
  worktreeId?: string
  /** Absolute worktree root, used to resolve absolute terminal file paths. */
  worktreePath?: string
  /** Worktree-relative starting directory for this terminal session. */
  sessionCwd?: string
  /** Open an http(s) URL; defaults to the desktop shell / browser. */
  onOpenUrl?: (url: string) => void
  /** Open a resolved worktree file in the app editor. */
  onOpenFile?: (target: ResolvedTerminalFileLink) => void
  /** Open a resolved file with the host OS default application. */
  onOpenPath?: (absolutePath: string) => void
  /** Reveal a resolved file in the host file manager. */
  onRevealPath?: (absolutePath: string) => void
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

const TERMINAL_FONT = "'Geist Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

function errorNotice(status: TerminalStatus, t: TerminalTranslate): Notice | null {
  if (status.phase === 'error') {
    switch (status.code) {
      case 'session_starting':
        return { tone: 'warning', text: t('Session is starting. Try again shortly.'), alert: true }
      case 'terminal_unavailable':
        return { tone: 'warning', text: t('The terminal is not available for this session.'), alert: true }
      case 'host_offline':
        return { tone: 'danger', text: t('The host is offline.'), alert: true }
      case 'host_timeout':
        return { tone: 'danger', text: t('The host did not respond.'), alert: true }
      case 'session_not_found':
        return { tone: 'danger', text: t('The session no longer exists.'), alert: true }
      default:
        return {
          tone: 'danger',
          text: status.message ?? t('Unable to attach to the terminal.'),
          alert: true,
        }
    }
  }
  if (status.phase === 'disconnected') {
    return {
      tone: 'warning',
      text: status.message ?? t('Connection closed.'),
      alert: true,
    }
  }
  return null
}

function endedNotice(status: TerminalStatus, t: TerminalTranslate): Notice | null {
  const ended = status.phase === 'ended'
    || status.sessionState === 'exited'
    || status.sessionState === 'failed'
    || status.sessionState === 'unavailable'
  if (!ended || status.phase === 'error' || status.phase === 'disconnected') {
    return null
  }
  if (status.sessionState === 'failed') {
    return { tone: 'danger', text: t('Session failed.') }
  }
  if (status.sessionState === 'unavailable') {
    return { tone: 'warning', text: t('Session unavailable.') }
  }
  if (status.exitKnown && status.exitCode !== null && status.exitCode > 0 && !status.exitRequested) {
    return { tone: 'muted', text: t('Session stopped (exit {code}).', { code: status.exitCode ?? '' }) }
  }
  return { tone: 'muted', text: t('Session stopped.') }
}

function noticesFor(status: TerminalStatus | null, t: TerminalTranslate): Notice[] {
  if (!status) return []
  const notices: Notice[] = []
  const error = errorNotice(status, t)
  if (error) {
    notices.push(error)
  } else {
    const ended = endedNotice(status, t)
    if (ended) notices.push(ended)
  }
  if (status.truncated) {
    notices.push({ tone: 'warning', text: t('Earlier output was truncated.') })
  }
  if (status.laggedBytes > 0) {
    notices.push({
      tone: 'warning',
      text: t('Output dropped ({bytes} bytes).', { bytes: status.laggedBytes.toLocaleString() }),
    })
  }
  return notices
}

function noticeClass(tone: NoticeTone): string {
  if (tone === 'danger') return 'text-danger'
  if (tone === 'warning') return 'text-warning'
  return 'text-muted'
}

interface TerminalMatch {
  row: number
  column: number
  length: number
}

function isMacPlatform(): boolean {
  if (typeof window !== 'undefined') {
    const shell = (window as unknown as { icodeShell?: { platform?: string } }).icodeShell
    if (shell?.platform !== undefined) return shell.platform === 'darwin'
  }
  if (typeof navigator === 'undefined') return false
  return /mac/i.test(navigator.platform || navigator.userAgent)
}

/**
 * True when the clipboard holds an image and no text. Screenshots arrive this
 * way; copied images usually carry a text fallback, which should win.
 */
function clipboardHasImageOnly(data: DataTransfer | null): boolean {
  if (data === null) return false
  if (data.getData('text/plain') !== '') return false
  if (Array.from(data.types ?? []).some((type) => type.startsWith('image/'))) {
    return true
  }
  return Array.from(data.items ?? []).some(
    (item) => item.kind === 'file' && item.type.startsWith('image/'),
  )
}

function findTerminalMatches(term: Terminal, query: string): TerminalMatch[] {
  const needle = query.toLowerCase()
  if (needle === '') return []
  const buffer = term.buffer.active
  const matches: TerminalMatch[] = []
  for (let row = 0; row < buffer.length && matches.length < 2000; row += 1) {
    const line = buffer.getLine(row)
    if (line === undefined || line.isWrapped) continue
    const text = line.translateToString(true).toLowerCase()
    let from = 0
    while (from <= text.length - needle.length && matches.length < 2000) {
      const at = text.indexOf(needle, from)
      if (at < 0) break
      matches.push({ row, column: at, length: needle.length })
      from = at + Math.max(1, needle.length)
    }
  }
  return matches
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
  mobileInput = false,
  forceDark = false,
  translate,
  socketOrigin,
  onStatusChange,
  noticeActions,
  worktreeId,
  worktreePath,
  sessionCwd,
  onOpenUrl,
  onOpenFile,
  onOpenPath,
  onRevealPath,
}: TerminalPaneProps) {
  const t = translate ?? defaultTranslate
  const containerRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const controllerRef = useRef<TerminalController | null>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const visibleRef = useRef(visible)
  const onSessionStateRef = useRef(onSessionState)
  const onStatusChangeRef = useRef(onStatusChange)
  onStatusChangeRef.current = onStatusChange
  const onInputReadyRef = useRef(onInputReady)
  const onInputStateChangeRef = useRef(onInputStateChange)
  const autoFocusRef = useRef(autoFocus)
  const [status, setStatus] = useState<TerminalStatus | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findMatches, setFindMatches] = useState<TerminalMatch[]>([])
  const [findIndex, setFindIndex] = useState(0)
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null)
  const [linkRequest, setLinkRequest] = useState<TerminalLinkRequest | null>(null)
  const [mobileInputValue, setMobileInputValue] = useState('')
  const linkTooltipRef = useRef<HTMLDivElement>(null)
  const worktreeIdRef = useRef(worktreeId)
  worktreeIdRef.current = worktreeId
  const worktreePathRef = useRef(worktreePath)
  worktreePathRef.current = worktreePath
  const sessionCwdRef = useRef(sessionCwd)
  sessionCwdRef.current = sessionCwd
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const onOpenFileRef = useRef(onOpenFile)
  onOpenFileRef.current = onOpenFile
  const onOpenPathRef = useRef(onOpenPath)
  onOpenPathRef.current = onOpenPath
  const onRevealPathRef = useRef(onRevealPath)
  onRevealPathRef.current = onRevealPath
  const translateRef = useRef(t)
  translateRef.current = t

  const closeLinkRequest = useCallback((): void => {
    setLinkRequest(null)
  }, [])

  function selectFindMatch(matches: TerminalMatch[], index: number): void {
    const term = terminalRef.current
    if (term === null || matches.length === 0) return
    const normalized = ((index % matches.length) + matches.length) % matches.length
    const match = matches[normalized]
    if (match === undefined) return
    term.select(match.column, match.row, match.length)
    term.scrollToLine(match.row)
    setFindIndex(normalized)
  }

  function runTerminalFind(query: string): void {
    const term = terminalRef.current
    const matches = term === null ? [] : findTerminalMatches(term, query)
    setFindMatches(matches)
    setFindIndex(0)
    if (matches.length > 0) selectFindMatch(matches, 0)
  }

  useEffect(() => {
    if (!findOpen) return
    const frame = requestAnimationFrame(() => findInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [findOpen])

  useEffect(() => {
    if (!findOpen) setFindQuery('')
  }, [findOpen])

  const shellClipboard = (typeof window === 'undefined'
    ? undefined
    : (window as unknown as {
        icodeShell?: {
          clipboard?: {
            readText: () => Promise<string>
            writeText: (text: string) => Promise<boolean>
          }
        }
      }).icodeShell?.clipboard)

  function writeClipboard(text: string): Promise<unknown> {
    if (shellClipboard !== undefined) return shellClipboard.writeText(text)
    return navigator.clipboard.writeText(text)
  }

  function readClipboard(): Promise<string> {
    if (shellClipboard !== undefined) return shellClipboard.readText()
    return navigator.clipboard.readText()
  }

  const menuItems: MenuItem[] = [
    {
      key: 'copy',
      label: t('Copy'),
      disabled: !(terminalRef.current?.hasSelection() ?? false),
      onSelect: () => {
        const term = terminalRef.current
        if (term === null) return
        const selection = term.getSelection()
        if (selection !== '') void writeClipboard(selection).catch(() => undefined)
      },
    },
    {
      key: 'paste',
      label: t('Paste'),
      disabled: status?.input !== 'held',
      onSelect: () => {
        void readClipboard()
          .then((text) => {
            if (text !== '') controllerRef.current?.sendInput(text)
          })
          .catch(() => undefined)
      },
    },
    {
      key: 'select-all',
      label: t('Select all'),
      onSelect: () => terminalRef.current?.selectAll(),
    },
    {
      key: 'clear',
      label: t('Clear'),
      onSelect: () => terminalRef.current?.clear(),
    },
    {
      key: 'find',
      label: t('Find'),
      separatorBefore: true,
      onSelect: () => setFindOpen(true),
    },
  ]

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
    // The tab click leaves focus on the tab strip; put it back on the
    // terminal so typing works as soon as the input lease is granted.
    if (autoFocusRef.current) terminalRef.current?.focus()
  }, [visible])

  /** A click is also a retry: leases can fail silently while a session resumes. */
  function focusTerminal(): void {
    if (!visibleRef.current) return
    terminalRef.current?.focus()
    controllerRef.current?.requestControl(false)
  }

  const terminalLinksRef = useRef<TerminalLinks | null>(null)
  const terminalTapRef = useRef<{ id: number; x: number; y: number } | null>(null)

  function onTerminalPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    focusTerminal()
    terminalTapRef.current = mobileInput && event.pointerType !== 'mouse'
      ? { id: event.pointerId, x: event.clientX, y: event.clientY }
      : null
  }

  function onTerminalPointerUp(event: ReactPointerEvent<HTMLDivElement>): void {
    const start = terminalTapRef.current
    terminalTapRef.current = null
    if (start === null || start.id !== event.pointerId) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return
    // Android WebView touch taps do not drive xterm's hover linkifier, so
    // resolve URL/file links at the tap point directly.
    void terminalLinksRef.current?.activateAtPoint(event.clientX, event.clientY).catch(() => undefined)
  }

  function onTerminalPointerCancel(): void {
    terminalTapRef.current = null
  }

  function onMobileInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const next = event.target.value
    if (next.startsWith(mobileInputValue)) {
      const added = next.slice(mobileInputValue.length)
      if (added !== '') controllerRef.current?.sendInput(added)
    } else {
      controllerRef.current?.sendInput(next)
    }
    setMobileInputValue(next)
  }

  function onMobileInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter') {
      event.preventDefault()
      controllerRef.current?.sendInput('\r')
      setMobileInputValue('')
      return
    }
    if (event.key === 'Backspace') {
      event.preventDefault()
      controllerRef.current?.sendInput('\x7f')
      setMobileInputValue((current) => current.slice(0, -1))
    }
  }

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
    let lastPhase: TerminalStatus['phase'] | null = null
    let attachedDims: { cols: number; rows: number } | null = null
    let controlHeld = false
    let attachSeen = false
    let controller: TerminalController | null = null
    let lastInput: TerminalStatus['input'] = 'none'
    let leaseRetries = 0
    let leaseRetryTimer: number | null = null

    const prefersLight = (): boolean => !forceDark && appPrefersLight()
    const themeOptions = terminalThemeOptions(prefersLight())
    const term = new Terminal({
      allowProposedApi: false,
      convertEol: false,
      // Blink follows focus, not the input lease; xterm draws the inactive
      // outline when the pane is not focused. The lease still gates stdin.
      cursorBlink: true,
      cursorInactiveStyle: 'outline',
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
    terminalRef.current = term
    const isMac = isMacPlatform()

    const openUrl = (url: string): void => {
      const handler = onOpenUrlRef.current
      if (handler !== undefined) {
        handler(url)
        return
      }
      const shell = (window as unknown as {
        icodeShell?: { openExternalUrl?: (value: string) => Promise<unknown> }
      }).icodeShell
      if (typeof shell?.openExternalUrl === 'function') {
        void shell.openExternalUrl(url)
        return
      }
      if (typeof window.open === 'function') {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    }

    const terminalLinks = installTerminalLinks({
      term,
      isMac,
      translate: (key, vars) => translateRef.current(key, vars),
      getFileLinkContext: () => {
        const id = worktreeIdRef.current
        if (id === undefined || id === '') return null
        return {
          worktreeId: id,
          worktreePath: worktreePathRef.current ?? null,
          sessionCwd: sessionCwdRef.current ?? null,
        }
      },
      fileExists: async (relativePath, signal) => {
        const id = worktreeIdRef.current
        if (id === undefined || id === '') return false
        try {
          const stat = await statFile(hostId, id, relativePath, signal)
          return stat.kind === 'file'
        } catch {
          return false
        }
      },
      openUrl,
      copyText: (text) => {
        void writeClipboard(text).catch(() => undefined)
      },
      openFile: (target) => {
        onOpenFileRef.current?.(target)
      },
      ...(onOpenPathRef.current === undefined
        ? {}
        : {
            openPath: (absolutePath: string) => {
              onOpenPathRef.current?.(absolutePath)
            },
          }),
      ...(onRevealPathRef.current === undefined
        ? {}
        : {
            revealPath: (absolutePath: string) => {
              onRevealPathRef.current?.(absolutePath)
            },
          }),
      requestAction: (request) => setLinkRequest(request),
      setTooltip: (text) => {
        const element = linkTooltipRef.current
        if (element === null) return
        if (text === null) {
          element.style.display = 'none'
          element.textContent = ''
          return
        }
        element.textContent = text
        element.style.display = 'block'
      },
      isDisposed: () => disposed,
    })
    terminalLinksRef.current = terminalLinks

    term.attachCustomKeyEventHandler((event) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        setFindOpen(true)
        return false
      }
      if (
        !isMac
        && event.type === 'keydown'
        && event.ctrlKey
        && !event.shiftKey
        && !event.altKey
        && !event.metaKey
        && event.key.toLowerCase() === 'v'
      ) {
        // Leave Ctrl+V to the browser so text pastes normally; xterm would
        // otherwise send ^V and cancel the native paste event. The capture
        // listener below turns an image-only clipboard into ^V instead.
        return false
      }
      return true
    })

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

    if (typeof window !== 'undefined') {
      if (typeof window.matchMedia === 'function') {
        media = window.matchMedia('(prefers-color-scheme: light)')
      }
      const onTheme = () => applyTerminalTheme(term, prefersLight())
      media?.addEventListener('change', onTheme)
      window.addEventListener('icode:theme-change', onTheme)
      const themeObserver = typeof MutationObserver !== 'undefined'
        ? new MutationObserver(onTheme)
        : null
      themeObserver?.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      })
      mediaCleanup = () => {
        media?.removeEventListener('change', onTheme)
        window.removeEventListener('icode:theme-change', onTheme)
        themeObserver?.disconnect()
      }
    }

    controller = new TerminalController({
      hostId,
      sessionId,
      socketOrigin,
      unableToConnectMessage: t('Unable to connect to the terminal.'),
      onData: (bytes) => {
        if (!disposed) term.write(bytes)
      },
      onReset: () => {
        if (disposed) return
        term.reset()
      },
      onStatus: (next) => {
        if (disposed) return
        const held = next.input === 'held'
        const gained = held && !controlHeld
        const lost = !held && controlHeld
        controlHeld = held
        term.options.disableStdin = !held
        const previousInput = lastInput
        lastInput = next.input
        if (held) leaseRetries = 0
        // A failed acquire lands back on 'none' with no banner. Retry it while
        // the pane is visible instead of leaving the terminal silently deaf.
        if (
          next.input === 'none'
          && previousInput === 'requesting'
          && visibleRef.current
          && leaseRetries < 2
        ) {
          leaseRetries += 1
          if (leaseRetryTimer !== null) window.clearTimeout(leaseRetryTimer)
          leaseRetryTimer = window.setTimeout(() => {
            leaseRetryTimer = null
            if (!disposed && visibleRef.current) controller?.requestControl(false)
          }, 400)
        }
        if (gained && visibleRef.current) {
          if (autoFocusRef.current) term.focus()
          scheduleFit()
        }
        if (lost) term.blur()
        setStatus(next)
        onStatusChangeRef.current?.(next)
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
        if (
          next.phase === 'attached'
          && (lastPhase !== 'attached' || !attachSeen)
        ) {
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
        lastPhase = next.phase
      },
    })
    controllerRef.current = controller
    term.onData((data) => controller?.sendInput(data))
    onInputReadyRef.current?.({
      send: (data) => controller?.sendInput(data) ?? false,
      focus: () => term.focus(),
    })

    const onPaste = (event: ClipboardEvent): void => {
      if (disposed || controller === null) return
      if (!clipboardHasImageOnly(event.clipboardData)) return
      // xterm can only paste text/plain. Forward an image-only clipboard as
      // Ctrl+V so the harness (e.g. Claude Code) reads the host clipboard.
      // Chromium still owns the OS clipboard while dispatching this event, so
      // wait for it to close before the harness calls OpenClipboard; otherwise
      // the read fails and the harness reports "no image in clipboard".
      event.preventDefault()
      event.stopPropagation()
      window.setTimeout(() => {
        controller?.sendInput('\x16')
      }, 100)
    }
    if (!isMac) host.addEventListener('paste', onPaste, true)

    controller.start()
    scheduleFit()

    return () => {
      disposed = true
      terminalLinksRef.current = null
      terminalLinks.dispose()
      if (frame !== null) cancelAnimationFrame(frame)
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      if (leaseRetryTimer !== null) window.clearTimeout(leaseRetryTimer)
      if (!isMac) host.removeEventListener('paste', onPaste, true)
      controllerRef.current = null
      onInputReadyRef.current?.(null)
      controller?.releaseControl()
      controller?.dispose()
      observer?.disconnect()
      mediaCleanup?.()
      media = null
      fitRef.current = null
      terminalRef.current = null
      term.dispose()
    }
  }, [hostId, sessionId, socketOrigin, forceDark])

  const notices = noticesFor(status, t)
  if (narrow && status?.cols && status.rows) {
    notices.push({
      tone: 'muted',
      text: t('This terminal is {cols}×{rows}; scroll to see all output.', { cols: status.cols, rows: status.rows }),
    })
  }
  const connecting = status === null || status.phase === 'connecting'
  const noticeActionsNode = status !== null && noticeActions !== undefined
    ? noticeActions(status)
    : null

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas"
      role="group"
      aria-label={t('Terminal for {title}', { title })}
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
          <span className="min-w-0 flex-1">{notice.text}</span>
          {index === 0 && noticeActionsNode !== null ? (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {noticeActionsNode}
            </span>
          ) : null}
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
      {findOpen ? (
        <div className="absolute right-2 top-2 z-20 flex items-center gap-1 rounded-md border border-line bg-panel/95 px-1.5 py-1 text-[11px] shadow-sm">
          <input
            ref={findInputRef}
            value={findQuery}
            placeholder={t('Find in terminal')}
            aria-label={t('Find in terminal')}
            className="h-6 w-40 min-w-0 rounded border border-line bg-canvas px-1.5 text-[11px] text-ink outline-none focus:border-accent"
            onChange={(event) => {
              const next = event.target.value
              setFindQuery(next)
              runTerminalFind(next)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                selectFindMatch(findMatches, findIndex + (event.shiftKey ? -1 : 1))
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setFindOpen(false)
              }
            }}
          />
          <span className="min-w-8 text-center tabular-nums text-muted">
            {findQuery === '' ? '' : findMatches.length === 0 ? '0/0' : `${findIndex + 1}/${findMatches.length}`}
          </span>
          <button
            type="button"
            className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-panel-raised hover:text-ink"
            aria-label={t('Previous match')}
            onClick={() => selectFindMatch(findMatches, findIndex - 1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-panel-raised hover:text-ink"
            aria-label={t('Next match')}
            onClick={() => selectFindMatch(findMatches, findIndex + 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-panel-raised hover:text-ink"
            aria-label={t('Close find')}
            onClick={() => setFindOpen(false)}
          >
            ×
          </button>
        </div>
      ) : null}
      {/*
        Keep the inset on this wrapper, outside the element the fit addon
        measures: Tailwind's border-box sizing makes getComputedStyle report
        the padded border-box height, and the fit addon only subtracts the
        terminal element's own padding. The 4px gutter matches Orca; the
        xterm host itself carries no second border or radius.
      */}
      <div className="flex min-h-0 flex-1 p-1">
        <div
          ref={containerRef}
          onPointerDown={onTerminalPointerDown}
          onPointerUp={onTerminalPointerUp}
          onPointerCancel={onTerminalPointerCancel}
          className={`h-full min-h-0 w-full ${narrow ? 'terminal-host-scroll' : 'overflow-hidden'}`}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenuAnchor({ x: event.clientX, y: event.clientY })
          }}
        />
      </div>
      {mobileInput ? (
        <input
          className="terminal-mobile-input"
          value={mobileInputValue}
          onChange={onMobileInputChange}
          onKeyDown={onMobileInputKeyDown}
          placeholder={t('Type in terminal…')}
          aria-label={t('Terminal input')}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          inputMode="text"
        />
      ) : null}
      <div
        ref={linkTooltipRef}
        aria-hidden="true"
        className="pointer-events-none absolute bottom-1 left-1 z-30 max-w-[80%] truncate rounded border border-line bg-panel/95 px-2 py-1 text-[11px] text-muted shadow-sm"
        style={{ display: 'none' }}
      />
      <TerminalLinkPopover
        request={linkRequest}
        label={t('Link actions')}
        onRun={(action) => {
          setLinkRequest(null)
          terminalRef.current?.focus()
          action.run()
        }}
        onClose={closeLinkRequest}
      />
      <Menu
        open={menuAnchor !== null}
        anchor={menuAnchor}
        items={menuItems}
        onClose={() => setMenuAnchor(null)}
        ariaLabel={t('Terminal actions')}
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
