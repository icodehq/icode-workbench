import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { ChatLiveLine, ChatRow } from '@shared/chat/projection'

const RENDER_WINDOW = 120
const RENDER_STEP = 120

export interface UseChatTranscriptScrollOptions {
  hostId: string
  sessionId: string
  visible: boolean
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
  streaming: Record<string, string>
  sessionState: string | undefined
  hasMore: boolean
  loadOlder: () => Promise<void>
}

export function useChatTranscriptScroll({
  hostId,
  sessionId,
  visible,
  rows,
  liveLine,
  streaming,
  sessionState,
  hasMore,
  loadOlder,
}: UseChatTranscriptScrollOptions) {
  const [pinned, setPinned] = useState(true)
  const [renderLimit, setRenderLimit] = useState(RENDER_WINDOW)
  const [leavingLine, setLeavingLine] = useState<ChatLiveLine | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const lastLiveLineRef = useRef<ChatLiveLine | null>(null)
  const lastClientHeightRef = useRef(0)
  const forcePinRef = useRef(false)

  useEffect(() => {
    setRenderLimit(RENDER_WINDOW)
    setLeavingLine(null)
    lastLiveLineRef.current = null
  }, [hostId, sessionId])

  // Let a settled activity line fade instead of vanishing; a new turn clears it.
  useEffect(() => {
    if (liveLine !== null) {
      lastLiveLineRef.current = liveLine
      setLeavingLine(null)
      return
    }
    const previous = lastLiveLineRef.current
    if (previous === null) return
    lastLiveLineRef.current = null
    setLeavingLine(previous)
    const timer = setTimeout(() => setLeavingLine(null), 600)
    return () => clearTimeout(timer)
  }, [liveLine])

  useLayoutEffect(() => {
    if (!visible || !pinned) return
    const element = scrollRef.current
    if (element === null) return
    element.scrollTop = element.scrollHeight
  }, [rows.length, pinned, streaming, visible, sessionState])

  useEffect(() => {
    pinnedRef.current = pinned
  }, [pinned])

  // Paced text and the live line grow without a store update; keep a pinned
  // transcript at the bottom while they reveal. The scroll element itself is
  // observed too: a banner appearing above it shrinks the viewport without
  // changing the content height.
  useEffect(() => {
    if (!visible) return
    const content = transcriptRef.current
    const element = scrollRef.current
    if (content === null || element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      lastClientHeightRef.current = element.clientHeight
      if (!pinnedRef.current) return
      element.scrollTop = element.scrollHeight
    })
    observer.observe(content)
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible, sessionId])

  // A window resize must not let the layout scroll event unpin a reader who
  // was at the bottom; re-anchor after the new layout settles.
  useEffect(() => {
    if (!visible) return
    const onResize = () => {
      if (!pinnedRef.current) return
      forcePinRef.current = true
      setPinned(true)
      requestAnimationFrame(() => {
        const element = scrollRef.current
        if (element !== null) element.scrollTop = element.scrollHeight
        forcePinRef.current = false
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [visible])

  const onScroll = useCallback(() => {
    const element = scrollRef.current
    if (element === null) return
    if (forcePinRef.current) return
    if (element.clientHeight !== lastClientHeightRef.current) {
      lastClientHeightRef.current = element.clientHeight
      return
    }
    setPinned(element.scrollHeight - element.scrollTop - element.clientHeight <= 90)
  }, [])

  const hiddenRows = Math.max(0, rows.length - renderLimit)
  const visibleRows = hiddenRows > 0 ? rows.slice(-renderLimit) : rows

  const revealEarlier = useCallback(() => {
    const element = scrollRef.current
    const before = element?.scrollHeight ?? 0
    const preserve = () => {
      requestAnimationFrame(() => {
        if (element !== null) element.scrollTop += element.scrollHeight - before
      })
    }
    if (hiddenRows > 0) {
      setRenderLimit((limit) => limit + RENDER_STEP)
      preserve()
      return
    }
    if (!hasMore) return
    void loadOlder().then(() => {
      setRenderLimit((limit) => limit + 200)
      preserve()
    }).catch(() => undefined)
  }, [hasMore, hiddenRows, loadOlder])

  const jumpToLatest = useCallback(() => {
    setPinned(true)
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [])

  return {
    pinned,
    hiddenRows,
    visibleRows,
    leavingLine,
    scrollRef,
    transcriptRef,
    onScroll,
    revealEarlier,
    jumpToLatest,
  }
}
