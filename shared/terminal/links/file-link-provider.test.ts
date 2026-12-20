import { describe, expect, it } from 'vitest'
import type { ILink, Terminal } from '@xterm/xterm'

import { createFileLinkProvider } from './file-link-provider'
import type { TerminalLinkBuffer, TerminalLinkBufferLine } from './terminal-link-buffer'
import type { ResolvedTerminalFileLink } from './file-link-paths'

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

function buffer(lines: TerminalLinkBufferLine[]): TerminalLinkBuffer {
  return { getLine: (y) => lines[y] }
}

function providerFor(
  text: string,
  fileExists: (path: string) => Promise<boolean>,
  onActivate: (event: MouseEvent, target: ResolvedTerminalFileLink) => void = () => undefined,
) {
  const terminal = {
    buffer: { active: buffer([line(text)]) },
  } as unknown as Terminal
  return createFileLinkProvider({
    term: terminal,
    getContext: () => ({
      worktreeId: 'wt_1',
      worktreePath: '/work/proj',
      sessionCwd: 'src',
    }),
    fileExists,
    onActivate,
    onHover: () => undefined,
    onLeave: () => undefined,
    isDisposed: () => false,
  })
}

function linksFor(provider: ReturnType<typeof createFileLinkProvider>): Promise<ILink[] | undefined> {
  return new Promise((resolve) => provider.provideLinks(1, resolve))
}

describe('file-link-provider', () => {
  it('links only paths the host confirms exist', async () => {
    const seen: string[] = []
    const provider = providerFor('Edited app.ts:4 and missing.ts', async (path) => {
      seen.push(path)
      return path === 'src/app.ts'
    })
    const links = await linksFor(provider)
    expect(seen.sort()).toEqual(['src/app.ts', 'src/missing.ts'])
    expect(links).toHaveLength(1)
    expect(links?.[0]?.text).toBe('app.ts:4')
    expect(links?.[0]?.range.start.y).toBe(1)
  })

  it('does not offer a link when the host reports no file', async () => {
    const provider = providerFor('see src/app.ts', async () => false)
    expect(await linksFor(provider)).toBeUndefined()
  })

  it('passes the resolved worktree-relative target to activation', async () => {
    let opened: ResolvedTerminalFileLink | null = null
    const provider = providerFor('Edited app.ts:4', async () => true, (_event, target) => {
      opened = target
    })
    const links = await linksFor(provider)
    expect(links).toHaveLength(1)
    links?.[0]?.activate({} as MouseEvent, links[0].text)
    expect(opened).toMatchObject({
      relativePath: 'src/app.ts',
      absolutePath: '/work/proj/src/app.ts',
      line: 4,
    })
  })
})
