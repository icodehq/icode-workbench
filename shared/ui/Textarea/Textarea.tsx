import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type TextareaHTMLAttributes,
} from 'react'

import { cn } from '../cn'

export type TextareaSize = 'sm' | 'md'

export interface TextareaAutoSize {
  minRows?: number
  maxRows?: number
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Grow with the content between `minRows` and `maxRows`; scroll after that. */
  autoSize?: boolean | TextareaAutoSize
  /** Draw the standalone field chrome. A composer card turns it off and owns the border. */
  bordered?: boolean
  size?: TextareaSize
}

const DEFAULT_MIN_ROWS = 1
const DEFAULT_MAX_ROWS = 8

function useAutoSize(
  ref: React.RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  minRows: number,
  maxRows: number,
  value: unknown,
) {
  const resize = useCallback(() => {
    const element = ref.current
    if (element === null) return
    if (!enabled) {
      element.style.height = ''
      element.style.overflowY = ''
      return
    }
    const style = getComputedStyle(element)
    const lineHeight = Number.parseFloat(style.lineHeight) || 20
    const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    const border = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0)
    const min = Math.round(lineHeight * minRows + padding + border)
    const max = Math.round(lineHeight * maxRows + padding + border)
    element.style.height = 'auto'
    const next = Math.min(Math.max(element.scrollHeight + border, min), max)
    element.style.height = `${next}px`
    element.style.overflowY = element.scrollHeight + border > max ? 'auto' : 'hidden'
  }, [enabled, maxRows, minRows, ref])

  useLayoutEffect(resize, [resize, value])

  useEffect(() => {
    const element = ref.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, resize])
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    autoSize = false,
    bordered = true,
    size = 'md',
    className,
    value,
    ...props
  },
  forwardedRef,
) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)
  const minRows = typeof autoSize === 'object' ? (autoSize.minRows ?? DEFAULT_MIN_ROWS) : DEFAULT_MIN_ROWS
  const maxRows = typeof autoSize === 'object' ? (autoSize.maxRows ?? DEFAULT_MAX_ROWS) : DEFAULT_MAX_ROWS
  useAutoSize(innerRef, autoSize !== false, minRows, maxRows, value)

  const setRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      innerRef.current = element
      if (typeof forwardedRef === 'function') forwardedRef(element)
      else if (forwardedRef !== null) forwardedRef.current = element
    },
    [forwardedRef],
  )

  return (
    <textarea
      ref={setRef}
      value={value}
      className={cn(
        'w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted/60',
        'disabled:cursor-not-allowed disabled:opacity-55',
        size === 'sm' ? 'text-label' : 'text-body',
        bordered
          ? 'rounded-md border border-line bg-canvas px-2.5 py-1.5 transition-[border-color,box-shadow] duration-150 focus:border-accent focus:ring-2 focus:ring-accent/25'
          : 'border-0 p-0',
        className,
      )}
      {...props}
    />
  )
})
