// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'

import { installTerminalLinks, resetTerminalLinkHover, type TerminalLinkRequest } from './terminal-links'
import type { ResolvedTerminalFileLink } from './file-link-paths'
import type { TerminalLinkBuffer, TerminalLinkBufferLine } from './terminal-link-buffer'

function line(text: string): TerminalLinkBufferLine {
  return {
    isWrapped: false,
    length: text.length,
    translateToString: () => text,
    getCell: (x) => ({
      getWidth: () => 1,
      getChars: () => text[x] ?? ' ',
    }),
  }
}

function buffer(text: string): TerminalLinkBuffer {
  return { getLine: (y) => (y === 0 ? line(text) : undefined) }
}

function fakeTerminal(text: string, providers: ILinkProvider[]): {
  term: Terminal
  element: HTMLDivElement
} {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const term = {
    element,
    buffer: { active: buffer(text) },
    options: {} as Record<string, unknown>,
    modes: { mouseTrackingMode: 'none' },
    hasSelection: () => false,
    registerLinkProvider: (provider: ILinkProvider) => {
      providers.push(provider)
      return { dispose: () => undefined }
    },
  } as unknown as Terminal
  return { term, element }
}

function linksFor(provider: ILinkProvider): Promise<ILink[] | undefined> {
  return new Promise((resolve) => provider.provideLinks(1, resolve))
}

function pressLink(element: HTMLElement, link: ILink, modifiers: MouseEventInit = {}): void {
  element.dispatchEvent(new MouseEvent('mousedown', {
    bubbles: true,
    button: 0,
    clientX: 10,
    clientY: 12,
    ...modifiers,
  }))
  link.activate(new MouseEvent('mouseup', {
    button: 0,
    clientX: 10,
    clientY: 12,
    ...modifiers,
  }), link.text)
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
}

afterEach(() => {
  document.body.innerHTML = ''
})
type OscLinkHandler = {
  activate: (event: MouseEvent, text: string) => void
  hover?: (event: MouseEvent, text: string) => void
  leave?: () => void
}

function oscHandler(term: Terminal): OscLinkHandler {
  const handler = (term.options as unknown as { linkHandler: OscLinkHandler | null }).linkHandler
  if (handler === null) throw new Error('missing OSC link handler')
  return handler
}

function pressOscLink(
  element: HTMLElement,
  handler: OscLinkHandler,
  text: string,
  modifiers: MouseEventInit = {},
): void {
  element.dispatchEvent(new MouseEvent('mousedown', {
    bubbles: true,
    button: 0,
    clientX: 10,
    clientY: 12,
    ...modifiers,
  }))
  handler.activate(new MouseEvent('mouseup', {
    button: 0,
    clientX: 10,
    clientY: 12,
    ...modifiers,
  }), text)
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
}


describe('installTerminalLinks', () => {
  it('opens the action popover on a plain URL click and opens directly with the modifier', async () => {
    const providers: ILinkProvider[] = []
    const { term, element } = fakeTerminal('see https://example.com/a', providers)
    const requests: TerminalLinkRequest[] = []
    const opened: string[] = []
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => null,
      openUrl: (url) => opened.push(url),
      copyText: () => undefined,
      requestAction: (request) => requests.push(request),
      setTooltip: () => undefined,
    })
    const linksForRow = await linksFor(providers[0]!)
    expect(linksForRow).toHaveLength(1)
    const link = linksForRow![0]!

    // Without a preceding pointer gesture the link activation is ignored.
    link.activate(new MouseEvent('mouseup', { button: 0 }), link.text)
    expect(requests).toHaveLength(0)

    pressLink(element, link)
    await Promise.resolve()
    expect(requests[0]).toMatchObject({
      kind: 'url',
      destination: 'https://example.com/a',
    })
    expect(requests[0]?.actions.map((action) => action.key)).toEqual(['open', 'copy'])

    pressLink(element, link, { ctrlKey: true })
    expect(opened).toEqual(['https://example.com/a'])
    links.dispose()
  })

  it('withholds a hovered link click from a mouse-aware TUI and restores mouse mode', async () => {
    const providers: ILinkProvider[] = []
    const { term, element } = fakeTerminal('see https://example.com/a', providers)
    ;(term as unknown as { modes: { mouseTrackingMode: string } }).modes.mouseTrackingMode = 'vt200'
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => null,
      openUrl: () => undefined,
      copyText: () => undefined,
      requestAction: () => undefined,
      setTooltip: () => undefined,
    })
    const link = (await linksFor(providers[0]!))![0]!
    link.hover?.(new MouseEvent('mousemove'), link.text)
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    expect((term.options as unknown as { mouseEventsRequireAlt?: boolean }).mouseEventsRequireAlt).toBe(true)
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await Promise.resolve()
    expect((term.options as unknown as { mouseEventsRequireAlt?: boolean }).mouseEventsRequireAlt).toBeUndefined()
    links.dispose()
  })

  it('offers verified file links and opens them at the parsed line', async () => {
    const providers: ILinkProvider[] = []
    const { term, element } = fakeTerminal('Edited src/a.ts:4', providers)
    const requests: TerminalLinkRequest[] = []
    const opened: ResolvedTerminalFileLink[] = []
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => ({
        worktreeId: 'wt_1',
        worktreePath: '/work/proj',
        sessionCwd: '',
      }),
      fileExists: async (path) => path === 'src/a.ts',
      openUrl: () => undefined,
      copyText: () => undefined,
      openFile: (target) => opened.push(target),
      requestAction: (request) => requests.push(request),
      setTooltip: () => undefined,
    })
    const linksForRow = await linksFor(providers[1]!)
    expect(linksForRow?.[0]?.text).toBe('src/a.ts:4')
    const link = linksForRow![0]!

    pressLink(element, link)
    await Promise.resolve()
    expect(requests[0]).toMatchObject({ kind: 'file', destination: 'src/a.ts:4' })
    expect(requests[0]?.actions.map((action) => action.key)).toEqual(['open-file', 'copy'])

    pressLink(element, link, { ctrlKey: true })
    expect(opened).toMatchObject([{
      relativePath: 'src/a.ts',
      absolutePath: '/work/proj/src/a.ts',
      line: 4,
    }])
    links.dispose()
  })

  it('opens HTTP(S) OSC 8 hyperlinks and withholds the click from a mouse-aware TUI', async () => {
    const providers: ILinkProvider[] = []
    const { term, element } = fakeTerminal('', providers)
    ;(term as unknown as { modes: { mouseTrackingMode: string } }).modes.mouseTrackingMode = 'vt200'
    const requests: TerminalLinkRequest[] = []
    const opened: string[] = []
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => null,
      openUrl: (url) => opened.push(url),
      copyText: () => undefined,
      requestAction: (request) => requests.push(request),
      setTooltip: () => undefined,
    })
    const handler = oscHandler(term)

    // Without a preceding pointer gesture the OSC link activation is ignored.
    handler.activate(new MouseEvent('mouseup', { button: 0 }), 'https://example.com/osc')
    expect(requests).toHaveLength(0)

    handler.hover?.(new MouseEvent('mousemove'), 'https://example.com/osc')
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    expect((term.options as unknown as { mouseEventsRequireAlt?: boolean }).mouseEventsRequireAlt).toBe(true)
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await Promise.resolve()
    expect((term.options as unknown as { mouseEventsRequireAlt?: boolean }).mouseEventsRequireAlt).toBeUndefined()

    pressOscLink(element, handler, 'https://example.com/osc')
    await Promise.resolve()
    expect(requests[0]).toMatchObject({
      kind: 'url',
      destination: 'https://example.com/osc',
    })
    expect(requests[0]?.actions.map((action) => action.key)).toEqual(['open', 'copy'])

    pressOscLink(element, handler, 'https://example.com/osc', { ctrlKey: true })
    await Promise.resolve()
    expect(opened).toEqual(['https://example.com/osc'])
    links.dispose()
  })

  it('turns OSC 8 path and file links into file actions and ignores other URI schemes', async () => {
    const providers: ILinkProvider[] = []
    const { term, element } = fakeTerminal('', providers)
    const requests: TerminalLinkRequest[] = []
    const opened: ResolvedTerminalFileLink[] = []
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => ({
        worktreeId: 'wt_1',
        worktreePath: '/work/proj',
        sessionCwd: '',
      }),
      openUrl: () => undefined,
      copyText: () => undefined,
      openFile: (target) => opened.push(target),
      requestAction: (request) => requests.push(request),
      setTooltip: () => undefined,
    })
    const handler = oscHandler(term)

    pressOscLink(element, handler, 'javascript:alert(1)')
    pressOscLink(element, handler, 'mailto:dev@example.com')
    pressOscLink(element, handler, 'vscode://file/work/proj/src/a.ts')
    await Promise.resolve()
    expect(requests).toHaveLength(0)

    pressOscLink(element, handler, 'README.md:12')
    await Promise.resolve()
    expect(requests[0]).toMatchObject({ kind: 'file', destination: 'README.md:12' })
    expect(requests[0]?.actions.map((action) => action.key)).toEqual(['open-file', 'copy'])

    pressOscLink(element, handler, 'file:///work/proj/src/a.ts#L4')
    await Promise.resolve()
    expect(requests[1]).toMatchObject({ kind: 'file', destination: 'src/a.ts:4' })

    pressOscLink(element, handler, 'README.md:12', { ctrlKey: true })
    await Promise.resolve()
    expect(opened).toMatchObject([{ relativePath: 'README.md', line: 12, column: null }])
    links.dispose()
  })

  it('clears the xterm link hover cache when the pointer leaves the screen', () => {
    const element = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    element.appendChild(screen)
    document.body.appendChild(element)
    const linkifier = { _lastBufferCell: { x: 4, y: 2 } }
    const term = {
      element,
      _core: { linkifier },
      buffer: { active: buffer('see https://example.com') },
      options: {} as Record<string, unknown>,
      modes: { mouseTrackingMode: 'none' },
      hasSelection: () => false,
      registerLinkProvider: () => ({ dispose: () => undefined }),
    } as unknown as Terminal
    const links = installTerminalLinks({
      term,
      isMac: false,
      translate: (key) => key,
      getFileLinkContext: () => null,
      openUrl: () => undefined,
      copyText: () => undefined,
      requestAction: () => undefined,
      setTooltip: () => undefined,
    })
    screen.dispatchEvent(new MouseEvent('mouseleave'))
    expect(linkifier._lastBufferCell).toBeUndefined()
    linkifier._lastBufferCell = { x: 1, y: 1 }
    links.dispose()
    resetTerminalLinkHover(term)
    expect(linkifier._lastBufferCell).toBeUndefined()
  })
})
