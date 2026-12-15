import { useCallback, useState, type MouseEvent, type RefObject } from 'react'

import type { ChatRow } from '@shared/chat/projection'
import { copyShortcutLabel, writeClipboardText } from '@shared/clipboard/text'
import type { SessionTranslate } from '@shared/session/session-status'
import { Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import { Copy, Quote } from '@shared/ui/icons'

import {
  readChatQuotableSelection,
  readChatSelection,
} from '../quote-selection'

interface OpenMenuState {
  anchor: MenuAnchor
  items: MenuItem[]
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function copyText(row: ChatRow | undefined): string | null {
  if (row === undefined) return null
  if (row.kind === 'assistant') {
    return row.actions !== undefined && row.text.trim() !== '' ? row.text : null
  }
  if (row.kind === 'user') {
    return row.text.trim() !== '' ? row.text : null
  }
  return null
}

function isUrlHref(href: string): boolean {
  return /^(?:https?:|mailto:|tel:)/iu.test(href)
}

export function useChatTranscriptContextMenu({
  rows,
  rootRef,
  translate,
  onQuote,
}: {
  rows: ChatRow[]
  rootRef: RefObject<HTMLElement | null>
  translate: SessionTranslate
  onQuote?: (text: string) => void
}) {
  const [menu, setMenu] = useState<OpenMenuState | null>(null)

  const onContextMenu = useCallback((event: MouseEvent<HTMLElement>) => {
    if (isEditableTarget(event.target)) return
    if (event.target instanceof Element && event.target.closest('[data-chat-selection-quote]') !== null) return
    const root = rootRef.current
    if (root === null) return
    const target = event.target instanceof Element ? event.target : null
    const selectedText = readChatSelection(root)
    const quoted = onQuote === undefined ? null : readChatQuotableSelection(root)
    const link = target?.closest('a[href]') ?? null
    const href = link?.getAttribute('href') ?? ''
    const codeBlock = target?.closest('[data-chat-code-block]') ?? null
    const codeText = codeBlock?.querySelector('[data-chat-code-content]')?.textContent ?? ''
    const messageElement = target?.closest('[data-chat-message-id]') ?? null
    const messageId = messageElement?.getAttribute('data-chat-message-id') ?? ''
    const messageRow = messageId === '' ? undefined : rows.find((row) => row.id === messageId)
    const messageText = copyText(messageRow)

    const items: MenuItem[] = []
    if (selectedText.trim() !== '') {
      items.push({
        key: 'copy-selection',
        label: translate('Copy'),
        shortcut: copyShortcutLabel(),
        icon: <Copy className="size-3.5" />,
        onSelect: () => { void writeClipboardText(selectedText).catch(() => undefined) },
      })
    }
    if (quoted !== null && onQuote !== undefined) {
      items.push({
        key: 'add-to-chat',
        label: translate('Add to chat'),
        icon: <Quote className="size-3.5" />,
        onSelect: () => onQuote(quoted.text),
      })
    }
    if (href !== '' && !href.startsWith('#')) {
      items.push({
        key: 'copy-link',
        label: isUrlHref(href) ? translate('Copy link') : translate('Copy path'),
        icon: <Copy className="size-3.5" />,
        onSelect: () => { void writeClipboardText(href).catch(() => undefined) },
      })
    }
    if (codeText !== '') {
      items.push({
        key: 'copy-code',
        label: translate('Copy code'),
        icon: <Copy className="size-3.5" />,
        onSelect: () => { void writeClipboardText(codeText, { code: true }).catch(() => undefined) },
      })
    }
    if (messageText !== null) {
      items.push({
        key: 'copy-message',
        label: translate('Copy message'),
        icon: <Copy className="size-3.5" />,
        onSelect: () => { void writeClipboardText(messageText).catch(() => undefined) },
      })
    }
    if (items.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    const anchorElement = messageElement ?? target
    setMenu({
      anchor: {
        x: event.clientX,
        y: event.clientY,
        element: anchorElement instanceof HTMLElement ? anchorElement : null,
      },
      items,
    })
  }, [onQuote, rootRef, rows, translate])

  const close = useCallback(() => setMenu(null), [])

  return {
    onContextMenu,
    menuOpen: menu !== null,
    menu: (
      <Menu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        items={menu?.items ?? []}
        onClose={close}
        ariaLabel={translate('Chat actions')}
      />
    ),
  }
}
