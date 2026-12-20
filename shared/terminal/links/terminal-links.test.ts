// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'

import { installTerminalLinks, type TerminalLinkRequest } from './terminal-links'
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
})
