import { useEffect, useRef, useState, type RefObject } from 'react'

import { useT } from '@shared/i18n'
import { Quote } from '@shared/ui/icons'

import { readChatQuotableSelection } from '../../quote-selection'

const DOUBLE_CLICK_SETTLE_MS = 500

interface QuoteRequest {
  text: string
  x: number
  y: number
  originX: number
}

/** Offers "Add to chat" beside a settled selection inside assistant prose. */
export function ChatSelectionQuote({
  rootRef,
  enabled,
  onAdd,
}: {
  rootRef: RefObject<HTMLElement | null>
  enabled: boolean
  onAdd: (text: string) => void
}) {
  const translate = useT()
  const [request, setRequest] = useState<QuoteRequest | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const onAddRef = useRef(onAdd)
  onAddRef.current = onAdd

  useEffect(() => {
    if (!enabled) {
      setRequest(null)
      return
    }
    let selectionChanged = false
    let timer: number | undefined
    let offered: string | null = null

    const show = (next: QuoteRequest | null): void => {
      offered = next?.text ?? null
      setRequest(next)
    }
    const close = (): void => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
      show(null)
    }
    const insideButton = (target: EventTarget | null): boolean => (
      target instanceof Node && buttonRef.current?.contains(target) === true
    )
    const onPointerDown = (event: PointerEvent): void => {
      if (insideButton(event.target)) return
      close()
      selectionChanged = false
    }
    const offer = (point: { x: number; y: number } | null, delay = 0): void => {
      if (!selectionChanged) return
      selectionChanged = false
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const quotable = readChatQuotableSelection(rootRef.current)
        if (quotable === null) {
          show(null)
          return
        }
        const rangeRect = quotable.range.getBoundingClientRect()
        const rects = typeof quotable.range.getClientRects === 'function'
          ? [...quotable.range.getClientRects()]
          : []
        const end = rects.at(-1) ?? rangeRect
        const x = point?.x ?? end.right ?? rangeRect.left
        const y = (point?.y ?? end.bottom) + 8
        const left = Math.max(8, Math.min(x, window.innerWidth - 132))
        const top = Math.max(8, Math.min(y, window.innerHeight - 42))
        // Anchor the entrance to the selection edge, even after edge clamping.
        const originX = Math.max(0, Math.min(x - left, 132))
        show({ text: quotable.text, x: left, y: top, originX })
      }, delay)
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 0 || insideButton(event.target)) return
      offer(
        { x: event.clientX, y: event.clientY },
        event.detail === 2 ? DOUBLE_CLICK_SETTLE_MS : 0,
      )
    }
    const onKeyUp = (): void => {
      if (insideButton(document.activeElement)) return
      offer(null, 0)
    }
    const onSelectionChange = (): void => {
      selectionChanged = true
      if (offered !== null) {
        const next = readChatQuotableSelection(rootRef.current)
        if (next === null || next.text !== offered) show(null)
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      close()
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [enabled, rootRef])

  if (request === null) return null
  return (
    <button
      ref={buttonRef}
      type="button"
      className="chat-selection-quote"
      style={{
        left: request.x,
        top: request.y,
        transformOrigin: `${request.originX}px 0px`,
      }}
      data-chat-selection-quote=""
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const text = request.text
        setRequest(null)
        onAddRef.current(text)
      }}
    >
      <Quote className="size-3.5" aria-hidden="true" />
      <span>{translate('Add to chat')}</span>
    </button>
  )
}
