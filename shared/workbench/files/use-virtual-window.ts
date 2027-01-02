import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from 'react'
import { computeVirtualWindow } from './virtual-window'

export interface VirtualWindowState {
  start: number
  end: number
  paddingTop: number
  paddingBottom: number
  /** Ref callback for the scroll container. */
  scrollRef: (element: HTMLElement | null) => void
  onScroll: (event: UIEvent<HTMLElement>) => void
}

/**
 * Fixed-row-height window over an existing scroll container. Before layout
 * measures a height (SSR, hidden panes, happy-dom) it falls back to a sensible
 * viewport so a long list never mounts every row at once.
 */
export function useVirtualWindow(input: {
  rowCount: number
  rowHeight: number
  overscan?: number
  initialViewportHeight?: number
}): VirtualWindowState {
  const { rowCount, rowHeight, overscan = 8, initialViewportHeight = 640 } = input
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 })
  const frameRef = useRef<number | null>(null)
  const elementRef = useRef<HTMLElement | null>(null)

  const measure = useCallback((element: HTMLElement) => {
    const next = { scrollTop: element.scrollTop, height: element.clientHeight }
    setViewport((current) =>
      current.scrollTop === next.scrollTop && current.height === next.height ? current : next)
  }, [])

  const scrollRef = useCallback((element: HTMLElement | null) => {
    elementRef.current = element
    if (element !== null) measure(element)
  }, [measure])

  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    const element = event.currentTarget
    if (frameRef.current !== null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      measure(element)
    })
  }, [measure])

  useEffect(() => {
    const element = elementRef.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure(element))
    observer.observe(element)
    return () => observer.disconnect()
  }, [measure])

  useEffect(() => () => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [])

  return useMemo(() => {
    const window = computeVirtualWindow({
      rowCount,
      scrollTop: viewport.scrollTop,
      viewportHeight: viewport.height > 0 ? viewport.height : initialViewportHeight,
      rowHeight,
      overscan,
    })
    return {
      start: window.start,
      end: window.end,
      paddingTop: window.paddingTop,
      paddingBottom: window.paddingBottom,
      scrollRef,
      onScroll,
    }
  }, [initialViewportHeight, onScroll, overscan, rowCount, rowHeight, scrollRef, viewport.height, viewport.scrollTop])
}
