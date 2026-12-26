import type { Root } from 'mdast'
import { isBotFileMention, normalizeBotWorkspacePath } from '../bot/bot-files'

/** Fragment prefix carried through Markdown to BotChatAnchor. */
export const BOT_FILE_LINK_PREFIX = '#bot-file:'

type WalkNode = {
  type: string
  value?: string
  children?: WalkNode[]
  [key: string]: unknown
}

function walk(node: WalkNode): void {
  const children = node.children
  if (children === undefined) return
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]
    if (child === undefined) continue
    if (child.type === 'inlineCode' && typeof child.value === 'string' && isBotFileMention(child.value)) {
      const path = normalizeBotWorkspacePath(child.value)
      if (path === null) continue
      children[index] = {
        type: 'link',
        url: `${BOT_FILE_LINK_PREFIX}${encodeURIComponent(path)}`,
        children: [child],
      }
      continue
    }
    if (child.type === 'link' || child.type === 'linkReference') continue
    walk(child)
  }
}

/**
 * Turns inline code spans that look like Bot-workspace file paths into links
 * carrying a `#bot-file:` fragment. BotChatAnchor opens them as file tabs;
 * chats without a Bot file-links provider never run this plugin.
 */
export function remarkBotFileLinks() {
  return (tree: Root): void => {
    walk(tree as unknown as WalkNode)
  }
}
