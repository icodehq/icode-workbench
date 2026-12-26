import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ReactMarkdown from 'react-markdown'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  markdownRehypePlugins,
  markdownRemarkPlugins,
} from '@shared/markdown/markdown-plugins'
import { remarkBotFileLinks } from '@shared/markdown/remark-bot-file-links'
import { BotChatAnchor, BotFileLinksContext, type BotFileLinksValue } from './bot-file-links'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function renderMarkdown(source: string, links: BotFileLinksValue): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      createElement(
        BotFileLinksContext.Provider,
        { value: links },
        createElement(
          ReactMarkdown,
          {
            remarkPlugins: [...markdownRemarkPlugins, remarkBotFileLinks],
            rehypePlugins: markdownRehypePlugins,
            components: { a: BotChatAnchor },
          },
          source,
        ),
      ),
    )
  })
  return container
}

describe('Bot chat file links', () => {
  it('turns workspace path inline code into clickable file links', async () => {
    const openFile = vi.fn()
    const refuse = vi.fn()
    const host = await renderMarkdown(
      'I wrote the notes to `notes/audit-pagination-rollout.md`.',
      { openFile, refuse },
    )
    const button = host.querySelector<HTMLButtonElement>('button.chat-file-link')
    expect(button).not.toBeNull()
    expect(button?.textContent).toBe('notes/audit-pagination-rollout.md')
    expect(host.querySelector('a')).toBeNull()
    await act(async () => { button?.click() })
    expect(openFile).toHaveBeenCalledWith('notes/audit-pagination-rollout.md')
    expect(refuse).not.toHaveBeenCalled()
  })

  it('leaves commands, branches and bare filenames as code', async () => {
    const host = await renderMarkdown(
      'Run `pnpm test`, branch `icode/audit-pagination`, file `plan.md`.',
      { openFile: vi.fn(), refuse: vi.fn() },
    )
    expect(host.querySelector('button.chat-file-link')).toBeNull()
    expect(host.querySelectorAll('code')).toHaveLength(3)
  })

  it('opens relative markdown file links and refuses escapes outside the workspace', async () => {
    const openFile = vi.fn()
    const refuse = vi.fn()
    const host = await renderMarkdown(
      'See [checklist](notes/checklist.md) and [passwd](../../etc/passwd) and [web](https://example.com).',
      { openFile, refuse },
    )
    const anchors = Array.from(host.querySelectorAll('a'))
    expect(anchors).toHaveLength(3)
    await act(async () => { anchors[0]?.click() })
    expect(openFile).toHaveBeenCalledWith('notes/checklist.md')
    await act(async () => { anchors[1]?.click() })
    expect(refuse).toHaveBeenCalledWith('../../etc/passwd')
    expect(host.querySelector('button.chat-file-link')).toBeNull()
  })
})
