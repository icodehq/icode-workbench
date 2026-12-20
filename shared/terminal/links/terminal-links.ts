import type { IDisposable, Terminal } from '@xterm/xterm'

import { createFileLinkProvider } from './file-link-provider'
import {
  parseFileLinkLocation,
  parseFileUriLink,
  resolveTerminalFileLink,
  type ParsedTerminalFileLink,
  type ResolvedTerminalFileLink,
  type TerminalFileLinkContext,
} from './file-link-paths'
import {
  findTerminalHttpLinkAtPosition,
  terminalBufferPositionForMouseEvent,
} from './link-hit-testing'
import {
  installTerminalLinkPointerGesture,
  isLinkModifierClick,
} from './link-gesture'
import { createUrlLinkProvider } from './url-link-provider'
import { classifyExternalUrl } from './url-routing'

export interface TerminalLinkAction {
  key: string
  label: string
  run: () => void
}

export interface TerminalLinkRequest {
  kind: 'url' | 'file'
  destination: string
  anchorX: number
  anchorY: number
  actions: TerminalLinkAction[]
}

export type TerminalLinkTranslate = (
  key: string,
  vars?: Record<string, string | number>,
) => string

export type TerminalLinksOptions = {
  term: Terminal
  isMac: boolean
  translate: TerminalLinkTranslate
  getFileLinkContext: () => (TerminalFileLinkContext & { worktreeId?: string | null }) | null
  fileExists?: (relativePath: string, signal?: AbortSignal) => Promise<boolean>
  openUrl: (url: string) => void
  copyText: (text: string) => void
  openFile?: (target: ResolvedTerminalFileLink) => void
  openPath?: (absolutePath: string) => void
  revealPath?: (absolutePath: string) => void
  requestAction: (request: TerminalLinkRequest) => void
  setTooltip: (text: string | null) => void
  isDisposed?: () => boolean
}

export type TerminalLinks = IDisposable

function fileDestination(target: ResolvedTerminalFileLink): string {
  const base = target.relativePath
  if (target.line === null) return base
  return target.column === null
    ? `${base}:${String(target.line)}`
    : `${base}:${String(target.line)}:${String(target.column)}`
}

/**
 * Installs HTTP(S) URL links, file links, and OSC 8 hyperlinks on one terminal.
 *
 * Plain click opens the compact link action popover; Cmd/Ctrl-click opens the
 * primary destination directly. In a mouse-aware TUI the click is withheld
 * from the PTY so the program cannot act on it as well.
 */
export function installTerminalLinks(options: TerminalLinksOptions): TerminalLinks {
  const { term, isMac, translate } = options
  const abort = new AbortController()
  let disposed = false
  let hovered = false

  const isDisposed = (): boolean => disposed || options.isDisposed?.() === true
  const modifier = isMac ? '⌘' : 'Ctrl'
  const urlHint = translate('Click for actions, {modifier}+click to open', { modifier })
  const fileHint = translate('Click for actions, {modifier}+click to open file', { modifier })
  const modifierDirect = (event: MouseEvent): boolean => isLinkModifierClick(event, isMac)

  const hasLinkUnderPointer = (event: MouseEvent): boolean => {
    if (hovered) return true
    const screen = term.element?.querySelector('.xterm-screen')
    if (screen?.classList.contains('xterm-cursor-pointer') === true) return true
    const position = terminalBufferPositionForMouseEvent(term, event)
    return position !== null && findTerminalHttpLinkAtPosition(term, position) !== null
  }

  const gesture = installTerminalLinkPointerGesture(term, {
    shouldSuppressMouseReport: (event) => {
      if (event.shiftKey) return false
      return hasLinkUnderPointer(event)
    },
  })

  function showTooltip(text: string): void {
    hovered = true
    options.setTooltip(text)
  }

  function hideTooltip(): void {
    hovered = false
    options.setTooltip(null)
  }

  function activateUrl(event: MouseEvent, rawUrl: string): void {
    if (isDisposed()) return
    const decision = classifyExternalUrl(rawUrl)
    if (decision.kind !== 'http') return
    if (!gesture.canActivate(event)) return
    event.preventDefault()
    if (modifierDirect(event)) {
      options.openUrl(decision.url)
      return
    }
    options.requestAction({
      kind: 'url',
      destination: decision.url,
      anchorX: event.clientX,
      anchorY: event.clientY,
      actions: [
        {
          key: 'open',
          label: translate('Open in browser'),
          run: () => options.openUrl(decision.url),
        },
        {
          key: 'copy',
          label: translate('Copy link'),
          run: () => options.copyText(decision.url),
        },
      ],
    })
  }

  function fileActions(target: ResolvedTerminalFileLink): TerminalLinkAction[] {
    const actions: TerminalLinkAction[] = []
    if (options.openFile !== undefined) {
      actions.push({
        key: 'open-file',
        label: translate('Open file'),
        run: () => options.openFile?.(target),
      })
    }
    if (options.openPath !== undefined && target.absolutePath !== null) {
      const absolute = target.absolutePath
      actions.push({
        key: 'open-default',
        label: translate('Open with default app'),
        run: () => options.openPath?.(absolute),
      })
    }
    if (options.revealPath !== undefined && target.absolutePath !== null) {
      const absolute = target.absolutePath
      actions.push({
        key: 'reveal',
        label: translate('Reveal in file manager'),
        run: () => options.revealPath?.(absolute),
      })
    }
    actions.push({
      key: 'copy',
      label: translate('Copy path'),
      run: () => options.copyText(target.absolutePath ?? target.relativePath),
    })
    return actions
  }

  function activateFile(event: MouseEvent, target: ResolvedTerminalFileLink): void {
    if (isDisposed() || options.openFile === undefined) return
    if (!gesture.canActivate(event)) return
    event.preventDefault()
    if (modifierDirect(event)) {
      if (event.shiftKey && options.openPath !== undefined && target.absolutePath !== null) {
        options.openPath(target.absolutePath)
        return
      }
      options.openFile(target)
      return
    }
    options.requestAction({
      kind: 'file',
      destination: fileDestination(target),
      anchorX: event.clientX,
      anchorY: event.clientY,
      actions: fileActions(target),
    })
  }

  function handleOscLink(event: MouseEvent | undefined, rawText: string): void {
    if (isDisposed() || event === undefined) return
    const value = rawText.trim()
    if (value === '') return
    if (
      /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value) &&
      !/^[A-Za-z]:[\\/]/u.test(value) &&
      !value.startsWith('file://')
    ) {
      return
    }
    const urlDecision = classifyExternalUrl(value)
    if (urlDecision.kind === 'http') {
      activateUrl(event, urlDecision.url)
      return
    }
    if (options.openFile === undefined) return
    const context = options.getFileLinkContext()
    if (context === null || context.worktreeId === undefined || context.worktreeId === null || context.worktreeId === '') {
      return
    }
    let parsed: ParsedTerminalFileLink | null = null
    if (value.startsWith('file://')) {
      parsed = parseFileUriLink(value)
    } else {
      const location = parseFileLinkLocation(value)
      parsed = location === null
        ? null
        : { ...location, startIndex: 0, endIndex: value.length, displayText: value }
    }
    if (parsed === null) return
    const resolved = resolveTerminalFileLink(parsed, context)
    if (resolved === null) return
    activateFile(event, resolved)
  }

  const urlProviderDisposable = term.registerLinkProvider(
    createUrlLinkProvider({
      term,
      activate: activateUrl,
      onHover: (_event, url) => showTooltip(`${url} (${urlHint})`),
      onLeave: hideTooltip,
      isDisposed,
    }),
  )

  let fileProviderDisposable: IDisposable | null = null
  if (options.openFile !== undefined && options.fileExists !== undefined) {
    fileProviderDisposable = term.registerLinkProvider(
      createFileLinkProvider({
        term,
        getContext: options.getFileLinkContext,
        fileExists: options.fileExists,
        signal: abort.signal,
        onActivate: activateFile,
        onHover: (_event, target) => showTooltip(`${fileDestination(target)} (${fileHint})`),
        onLeave: hideTooltip,
        isDisposed,
      }),
    )
  }

  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: (event, text) => handleOscLink(event, text),
    hover: (_event, text) => showTooltip(`${text} (${urlHint})`),
    leave: hideTooltip,
  }

  return {
    dispose: () => {
      if (disposed) return
      disposed = true
      abort.abort()
      hovered = false
      options.setTooltip(null)
      urlProviderDisposable.dispose()
      fileProviderDisposable?.dispose()
      gesture.dispose()
      if (term.options.linkHandler !== null) term.options.linkHandler = null
    },
  }
}
