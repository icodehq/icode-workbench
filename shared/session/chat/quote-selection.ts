const QUOTE_SOURCE_SELECTOR = '[data-chat-quote-source]'
const SHOW_TEXT = typeof NodeFilter === 'undefined' ? 4 : NodeFilter.SHOW_TEXT

function textOf(node: Text): string {
  return node.data
}

function isSelectableText(node: Text): boolean {
  const parent = node.parentElement
  if (parent === null) return false
  if (typeof getComputedStyle !== 'function') return true
  return getComputedStyle(parent).userSelect !== 'none'
}

/** Triple-click ranges can end outside the reply; check selected text edges instead. */
export function selectedTextEdges(range: Range): { first: Text; last: Text } | null {
  const container = range.commonAncestorContainer
  if (container instanceof Text) {
    return textOf(container).length > 0 ? { first: container, last: container } : null
  }
  const walker = document.createTreeWalker(container, SHOW_TEXT)
  const covered: Text[] = []
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.length
    if (start < end) covered.push(node)
  }
  const first = covered.find(isSelectableText)
  let last: Text | undefined
  for (let index = covered.length - 1; index >= 0; index -= 1) {
    const node = covered[index]
    if (node !== undefined && isSelectableText(node)) {
      last = node
      break
    }
  }
  return first !== undefined && last !== undefined ? { first, last } : null
}

/** The raw selected text when the selection lives inside `root`. */
export function readChatSelection(root: HTMLElement | null): string {
  if (root === null || typeof window === 'undefined') return ''
  const selection = window.getSelection()
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return ''
  return selection.toString()
}

/**
 * A selection that can be quoted: its first and last selectable characters must
 * sit inside the same assistant prose source, so controls and timestamps never
 * leak into a quote.
 */
export function readChatQuotableSelection(
  root: HTMLElement | null,
): { text: string; range: Range } | null {
  if (root === null || typeof window === 'undefined') return null
  const selection = window.getSelection()
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  const edges = selectedTextEdges(range)
  const source = edges?.first.parentElement?.closest(QUOTE_SOURCE_SELECTOR)
  if (edges === null || source === null || source === undefined || !source.contains(edges.last)) {
    return null
  }
  const text = selection.toString().trim()
  return text === '' ? null : { text, range }
}
