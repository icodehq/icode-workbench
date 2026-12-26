import { createContext, useContext, type ComponentPropsWithoutRef } from 'react'
import type { ExtraProps } from 'react-markdown'

import { resolveMarkdownHref } from '@shared/markdown/links'
import { BOT_FILE_LINK_PREFIX } from '@shared/markdown/remark-bot-file-links'

export interface BotFileLinksValue {
  /** Open a workspace-relative file inside this Bot's workspace. */
  openFile: (path: string) => void
  /** Report a link that leaves the Bot's workspace. */
  refuse: (rawPath: string) => void
}

/** Present only inside a Bot chat; absent in every normal session. */
export const BotFileLinksContext = createContext<BotFileLinksValue | null>(null)

export function useBotFileLinks(): BotFileLinksValue | null {
  return useContext(BotFileLinksContext)
}

type AnchorProps = ComponentPropsWithoutRef<'a'> & ExtraProps

/**
 * Chat markdown anchor used in Bot chats. Relative file links and the
 * `#bot-file:` links built from inline-code paths open as Bot file tabs;
 * links outside the workspace are refused rather than followed.
 */
export function BotChatAnchor({ href, children, node: _node, ...props }: AnchorProps) {
  const links = useContext(BotFileLinksContext)
  if (links !== null && href !== undefined) {
    if (href.startsWith(BOT_FILE_LINK_PREFIX)) {
      const raw = href.slice(BOT_FILE_LINK_PREFIX.length)
      let path = raw
      try {
        path = decodeURIComponent(raw)
      } catch {
        // Keep the raw fragment when decoding fails.
      }
      return (
        <button
          type="button"
          className="chat-file-link"
          title={path}
          onClick={() => links.openFile(path)}
        >
          {children}
        </button>
      )
    }
    const target = resolveMarkdownHref(href, '')
    if (target.kind === 'file') {
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault()
            links.openFile(target.path)
          }}
        >
          {children}
        </a>
      )
    }
    if (target.kind === 'blocked' && target.reason === 'outside-worktree') {
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault()
            links.refuse(href)
          }}
        >
          {children}
        </a>
      )
    }
  }
  return (
    <a href={href} {...props}>
      {children}
    </a>
  )
}
