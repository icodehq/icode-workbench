import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { ChatLiveLine, ChatRow } from '@shared/chat/projection'
import { motionReduced } from '@shared/motion/motion-preference'

const RENDER_WINDOW = 120
const RENDER_STEP = 120
/** Start revealing/loading older history this far above the scroll viewport. */
const OLDER_HISTORY_PREFETCH_PX = 600

export interface UseChatTranscriptScrollOptions {
  hostId: string
  sessionId: string
  visible: boolean
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
  streaming: Record<string, string>
  sessionState: string | undefined
  hasMore: boolean
  loadOlder: () => Promise<number>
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
  const leavingLineRef = useRef<ChatLiveLine | null>(null)
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [autoStopped, setAutoStopped] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null)
  const [transcriptNode, setTranscriptNode] = useState<HTMLDivElement | null>(null)
  const setScrollRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    setScrollNode(node)
  }, [])
  const setTranscriptRef = useCallback((node: HTMLDivElement | null) => {
    transcriptRef.current = node
    setTranscriptNode(node)
  }, [])
  const pinnedRef = useRef(true)
  const lastLiveLineRef = useRef<ChatLiveLine | null>(null)
  const lastClientHeightRef = useRef(0)
  const forcePinRef = useRef(false)
  const historyKeyRef = useRef(`${hostId}:${sessionId}`)
  historyKeyRef.current = `${hostId}:${sessionId}`
  /** Scroll height before older rows prepend, restored in a layout effect. */
  const anchorRef = useRef<{ element: HTMLDivElement; before: number } | null>(null)
  const loadingEarlierRef = useRef(false)

  useEffect(() => {
    setRenderLimit(RENDER_WINDOW)
    leavingLineRef.current = null
    setLeavingLine(null)
    setLoadingEarlier(false)
    setLoadFailed(false)
    setAutoStopped(false)
    loadingEarlierRef.current = false
    anchorRef.current = null
    lastLiveLineRef.current = null
  }, [hostId, sessionId])

  // Let a settled activity line fade instead of vanishing; a new turn clears it.
  useEffect(() => {
    if (liveLine !== null) {
      lastLiveLineRef.current = liveLine
      // Projection yields a fresh liveLine object on each update. Only touch
      // state when there is actually a fading line to clear.
      if (leavingLineRef.current !== null) {
        leavingLineRef.current = null
        setLeavingLine(null)
      }
      return
    }
    const previous = lastLiveLineRef.current
    if (previous === null) return
    lastLiveLineRef.current = null
    leavingLineRef.current = previous
    setLeavingLine(previous)
    const timer = setTimeout(() => {
      leavingLineRef.current = null
      setLeavingLine(null)
    }, 600)
    return () => clearTimeout(timer)
  }, [liveLine])

  useLayoutEffect(() => {
    if (!visible || !pinned) return
    const element = scrollRef.current
    if (element === null) return
    element.scrollTop = element.scrollHeight
  }, [rows.length, pinned, streaming, visible, sessionState])

  // Prepending older rows must keep the reader's row in place. Doing it in a
  // layout effect adjusts before paint (and before IntersectionObserver reads geometry).
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (anchor === null) return
    anchorRef.current = null
    anchor.element.scrollTop += anchor.element.scrollHeight - anchor.before
  }, [renderLimit, rows.length])

  useEffect(() => {
    pinnedRef.current = pinned
  }, [pinned])

  // Paced text and the live line grow without a store update; keep a pinned
  // transcript at the bottom while they reveal. The scroll element itself is
  // observed too: a banner appearing above it shrinks the viewport without
  // changing the content height.
  useEffect(() => {
    if (!visible || transcriptNode === null || scrollNode === null) return
    if (typeof ResizeObserver === 'undefined') return
    lastClientHeightRef.current = scrollNode.clientHeight
    const observer = new ResizeObserver(() => {
      lastClientHeightRef.current = scrollNode.clientHeight
      if (!pinnedRef.current) return
      scrollNode.scrollTop = scrollNode.scrollHeight
    })
    observer.observe(transcriptNode)
    observer.observe(scrollNode)
    return () => observer.disconnect()
  }, [visible, sessionId, transcriptNode, scrollNode])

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
    const nextPinned = element.scrollHeight - element.scrollTop - element.clientHeight <= 90
    // Keep the ref current synchronously so a ResizeObserver callback arriving
    // before the next effect cannot re-pin the transcript underneath the reader.
    pinnedRef.current = nextPinned
    setPinned(nextPinned)
  }, [])

  const hiddenRows = Math.max(0, rows.length - renderLimit)
  const visibleRows = hiddenRows > 0 ? rows.slice(-renderLimit) : rows
  const hasOlder = hiddenRows > 0 || hasMore

  const revealEarlier = useCallback(() => {
    if (loadingEarlierRef.current) return
    const element = scrollRef.current
    if (element === null) return
    if (hiddenRows > 0) {
      anchorRef.current = { element, before: element.scrollHeight }
      setRenderLimit((limit) => limit + RENDER_STEP)
      return
    }
    if (!hasMore) return
    const key = historyKeyRef.current
    loadingEarlierRef.current = true
    setLoadingEarlier(true)
    void loadOlder().then((added) => {
      if (historyKeyRef.current !== key) return
      if (added > 0) {
        const current = scrollRef.current
        if (current !== null) anchorRef.current = { element: current, before: current.scrollHeight }
        setRenderLimit((limit) => limit + added)
      } else {
        // Stop auto-loading when a page makes no progress; the row offers a manual retry.
        setAutoStopped(true)
      }
    }).catch(() => {
      if (historyKeyRef.current !== key) return
      setLoadFailed(true)
    }).finally(() => {
      if (historyKeyRef.current !== key) return
      loadingEarlierRef.current = false
      setLoadingEarlier(false)
    })
  }, [hasMore, hiddenRows, loadOlder])

  const loadEarlierManually = useCallback(() => {
    setLoadFailed(false)
    setAutoStopped(false)
    revealEarlier()
  }, [revealEarlier])

  const revealEarlierRef = useRef(revealEarlier)
  revealEarlierRef.current = revealEarlier
  const autoLoadAvailable = typeof IntersectionObserver !== 'undefined'
  const canAutoLoad = visible && hasOlder && !loadingEarlier && !loadFailed
    && !autoStopped && autoLoadAvailable

  // A sentinel above the top row pulls history in before the reader reaches it,
  // like Orca's older-history sentinel. Re-observe after every reveal so a page
  // that still leaves the sentinel in range keeps filling.
  useEffect(() => {
    if (!canAutoLoad || sentinel === null) return
    const root = scrollRef.current
    if (root === null) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) revealEarlierRef.current()
    }, { root, rootMargin: `${OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px` })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [canAutoLoad, sentinel, visible, hostId, sessionId, hiddenRows, rows.length, hasMore, renderLimit])

  const jumpToLatest = useCallback(() => {
    pinnedRef.current = true
    setPinned(true)
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [])

  /** Align a row with the top of the scroll viewport, like Orca's message scroll action. */
  const scrollRowToTop = useCallback((row: HTMLElement | null) => {
    const element = scrollRef.current
    if (element === null || row === null) return
    const top = Math.max(
      0,
      element.scrollTop + row.getBoundingClientRect().top - element.getBoundingClientRect().top - 12,
    )
    pinnedRef.current = false
    setPinned(false)
    if (typeof element.scrollTo === 'function') {
      element.scrollTo({ top, behavior: motionReduced() ? 'auto' : 'smooth' })
    } else {
      element.scrollTop = top
    }
  }, [])

  return {
    pinned,
    hiddenRows,
    visibleRows,
    leavingLine,
    scrollRef: setScrollRef,
    transcriptRef: setTranscriptRef,
    onScroll,
    hasOlder,
    sentinelRef: setSentinel,
    loadingEarlier,
    loadFailed,
    autoStopped,
    autoLoadAvailable,
    onLoadEarlier: loadEarlierManually,
    jumpToLatest,
    scrollRowToTop,
  }
}
