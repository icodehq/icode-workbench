import type { Element, ElementContent, Root, RootContent, Text } from 'hast'

/** Elements whose text must not be split into word spans. */
const SKIP_TEXT = new Set(['code', 'pre', 'script', 'style'])

const WHITESPACE = /^\s+$/u

function wordSpans(text: Text): Array<Text | Element> {
  const parts = text.value.split(/(\s+)/u)
  const out: Array<Text | Element> = []
  for (const part of parts) {
    if (part === '') continue
    if (WHITESPACE.test(part)) {
      out.push({ type: 'text', value: part })
      continue
    }
    out.push({
      type: 'element',
      tagName: 'span',
      properties: { dataWord: '' },
      children: [{ type: 'text', value: part }],
    })
  }
  return out
}

function walkChildren(parent: Root | Element, insideSkipped: boolean): void {
  const next: Array<RootContent | ElementContent> = []
  for (const child of parent.children) {
    if (child.type === 'text' && !insideSkipped) {
      next.push(...wordSpans(child))
      continue
    }
    if (child.type === 'element') {
      walkChildren(child, insideSkipped || SKIP_TEXT.has(child.tagName))
    }
    next.push(child)
  }
  parent.children = parent.type === 'root'
    ? next as RootContent[]
    : next as ElementContent[]
}

/**
 * Wrap rendered words in `[data-word]` spans so a stylesheet can fade them as
 * they arrive. Runs after sanitize; only text outside code receives spans.
 */
export function rehypeChatWordFade() {
  return (tree: Root): void => {
    walkChildren(tree, false)
  }
}
