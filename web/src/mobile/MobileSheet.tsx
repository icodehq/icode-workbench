import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CloseIcon, RefreshIcon } from '../components/workbench/icons'
import { useT } from '../i18n'

export interface MobileSheetTab {
  key: string
  label: string
}

interface MobileSheetProps {
  open: boolean
  title: string
  subtitle?: string
  tabs: readonly MobileSheetTab[]
  activeTab: string
  onTabChange: (key: string) => void
  onClose: () => void
  onRefresh?: () => void
  refreshing?: boolean
  children: ReactNode
  footer?: ReactNode
}

interface DragSession {
  pointerId: number
  startY: number
  startHeight: number
  height: number
  lastHeight: number
  lastAt: number
  velocity: number
  moved: boolean
}

type Detent = 'medium' | 'expanded'

const CLOSE_DURATION = 300

/**
 * A phone bottom sheet: the top edge follows the finger 1:1, then the release
 * projects to close / medium / expanded. The header and grab bar are the drag
 * surface; the body keeps native scrolling.
 */
export function MobileSheet({
  open,
  title,
  subtitle,
  tabs,
  activeTab,
  onTabChange,
  onClose,
  onRefresh,
  refreshing = false,
  children,
  footer,
}: MobileSheetProps) {
  const t = useT()
  const titleId = useId()
  const sheetRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const dragRef = useRef<DragSession | null>(null)
  const springRef = useRef<number | null>(null)
  const [mounted, setMounted] = useState(false)
  const [visible, setVisible] = useState(false)
  const [detent, setDetent] = useState<Detent>('medium')
  const [heightPx, setHeightPx] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => () => {
    if (springRef.current !== null) window.cancelAnimationFrame(springRef.current)
  }, [])

  useEffect(() => {
    if (!open) {
      if (!mounted) return
      stopSpring()
      setVisible(false)
      const timer = window.setTimeout(() => {
        setMounted(false)
        setHeightPx(null)
      }, CLOSE_DURATION)
      return () => window.clearTimeout(timer)
    }

    restoreFocus.current = typeof document === 'undefined'
      ? null
      : document.activeElement instanceof HTMLElement ? document.activeElement : null
    setMounted(true)
    setDetent('medium')
    setHeightPx(null)
    setDragging(false)
    let inner = 0
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setVisible(true))
    })
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 60)
    return () => {
      window.cancelAnimationFrame(outer)
      window.cancelAnimationFrame(inner)
      window.clearTimeout(focusTimer)
      const target = restoreFocus.current
      restoreFocus.current = null
      if (target !== null && target.isConnected) target.focus()
    }
    // The sheet re-enters only on an open transition; `mounted` must not
    // retrigger the entrance animation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!mounted) return null

  function parentHeight(): number {
    return sheetRef.current?.parentElement?.getBoundingClientRect().height
      ?? window.innerHeight
  }

  function stopSpring(): void {
    if (springRef.current !== null) {
      window.cancelAnimationFrame(springRef.current)
      springRef.current = null
    }
  }

  /**
   * Animate the height to its detent with a critically damped spring that
   * starts at the finger's release velocity. Re-grabbing mid-settle freezes
   * the sheet wherever it is, so the gesture never waits for an animation.
   */
  function settle(
    from: number,
    to: number,
    velocityPxMs: number,
    next: Detent,
  ): void {
    stopSpring()
    setDetent(next)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce || from === to) {
      setHeightPx(null)
      return
    }
    const omega = (2 * Math.PI) / 0.32
    let x = from - to
    let v = velocityPxMs * 1000
    let last = performance.now()
    const frame = (now: number): void => {
      const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000))
      last = now
      const accel = -omega * omega * x - 2 * omega * v
      v += accel * dt
      x += v * dt
      setHeightPx(to + x)
      if (Math.abs(x) < 0.5 && Math.abs(v) < 12) {
        springRef.current = null
        setHeightPx(null)
        return
      }
      springRef.current = window.requestAnimationFrame(frame)
    }
    springRef.current = window.requestAnimationFrame(frame)
  }

  function startDrag(event: React.PointerEvent<HTMLElement>): void {
    if (!visible) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if ((event.target as HTMLElement).closest('button, input, textarea, select, a')) return
    const sheet = sheetRef.current
    if (sheet === null) return
    stopSpring()
    // Read the live presentation height so a mid-settle grab continues from
    // where the sheet is on screen instead of jumping to a detent.
    const startHeight = sheet.getBoundingClientRect().height
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      height: startHeight,
      lastHeight: startHeight,
      lastAt: performance.now(),
      velocity: 0,
      moved: false,
    }
    setDragging(true)
    setHeightPx(startHeight)
    try {
      sheet.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointers cannot be captured.
    }
  }

  function moveDrag(event: React.PointerEvent<HTMLElement>): void {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const parent = parentHeight()
    const maxHeight = parent * 0.92
    // Short landscape viewports need to be able to drag below the close
    // threshold; a fixed 180px floor would make dismissal impossible there.
    const minHeight = Math.min(160, parent * 0.25)
    const height = Math.max(minHeight, Math.min(maxHeight, drag.startHeight + (drag.startY - event.clientY)))
    drag.height = height
    setHeightPx(height)
    if (Math.abs(event.clientY - drag.startY) > 4) drag.moved = true
    const stamp = performance.now()
    const elapsed = Math.max(1, stamp - drag.lastAt)
    drag.velocity = (height - drag.lastHeight) / elapsed
    drag.lastHeight = height
    drag.lastAt = stamp
  }

  function finishDrag(event: React.PointerEvent<HTMLElement>): void {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    try {
      if (sheetRef.current?.hasPointerCapture(event.pointerId)) {
        sheetRef.current.releasePointerCapture(event.pointerId)
      }
    } catch {
      // The pointer may already be gone.
    }
    setDragging(false)

    if (!drag.moved) {
      setHeightPx(null)
      setDetent((current) => current === 'expanded' ? 'medium' : 'expanded')
      return
    }

    const idle = performance.now() - drag.lastAt
    const velocity = idle > 80 ? 0 : drag.velocity
    const projected = drag.height + velocity * 320
    const parent = parentHeight()
    if (projected < parent * 0.34) {
      // Keep the dragged height while it slides away; resetting to the medium
      // detent first would make the sheet visibly grow on its way out.
      setHeightPx(drag.height)
      setVisible(false)
      onClose()
      return
    }
    const next: Detent = projected > parent * 0.8 ? 'expanded' : 'medium'
    // A thumb flick can be faster than the sheet can travel without leaving
    // the screen; cap the handoff so the overshoot stays inside the viewport.
    const handoff = Math.max(-3, Math.min(3, velocity))
    settle(drag.height, parent * (next === 'expanded' ? 0.92 : 0.64), handoff, next)
  }

  function cancelDrag(): void {
    const drag = dragRef.current
    if (drag === null) return
    dragRef.current = null
    setDragging(false)
    settle(drag.height, parentHeight() * 0.64, 0, 'medium')
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = [...(sheetRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? [])].filter((element) => element.offsetParent !== null)
    if (focusable.length === 0) return
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const style: React.CSSProperties = {
    height: heightPx !== null
      ? `${heightPx}px`
      : detent === 'expanded' ? '92%' : '64%',
    transform: visible ? 'translateY(0)' : 'translateY(100%)',
    transition: heightPx !== null || dragging
      ? 'transform 280ms cubic-bezier(0.32, 0.72, 0, 1)'
      : 'height 300ms cubic-bezier(0.32, 0.72, 0, 1), transform 280ms cubic-bezier(0.32, 0.72, 0, 1)',
  }

  return (
    <div className="absolute inset-0 z-50">
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`absolute inset-0 bg-black/45 transition-opacity duration-200 ${visible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`}
      />
      <section
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={style}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={cancelDrag}
        onKeyDown={onKeyDown}
        className="mobile-sheet-panel absolute inset-x-0 bottom-0 flex min-h-0 flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-[0_-24px_60px_rgba(0,0,0,0.35)]"
      >
        <div
          role="button"
          tabIndex={0}
          aria-label={t('Drag to resize')}
          onPointerDown={startDrag}
          className="flex h-7 shrink-0 touch-none items-center justify-center"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            setDetent((current) => current === 'expanded' ? 'medium' : 'expanded')
          }}
        >
          <span aria-hidden="true" className="h-1 w-9 rounded-full bg-line-strong" />
        </div>

        <div
          onPointerDown={startDrag}
          className="flex shrink-0 touch-none items-start gap-1 px-2 pb-2 pl-4 select-none"
        >
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id={titleId} className="truncate text-[15px] font-semibold text-ink">{title}</h2>
            {subtitle !== undefined && subtitle !== '' ? (
              <p className="mt-0.5 truncate text-[11px] text-muted">{subtitle}</p>
            ) : null}
          </div>
          {onRefresh !== undefined ? (
            <button
              type="button"
              aria-label={t('Refresh')}
              onClick={onRefresh}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted active:bg-panel-raised"
            >
              <span className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined}>
                <RefreshIcon className="h-4 w-4" />
              </span>
            </button>
          ) : null}
          <button
            ref={closeRef}
            type="button"
            aria-label={t('Close')}
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted active:bg-panel-raised"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label={t('Worktree panels')}
          className="flex shrink-0 gap-1 px-3 pb-2.5"
        >
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={tab.key === activeTab}
              onClick={() => onTabChange(tab.key)}
              className={`h-9 flex-1 rounded-lg text-[12px] font-medium transition-colors ${
                tab.key === activeTab
                  ? 'bg-panel-raised text-ink shadow-[0_1px_2px_rgba(0,0,0,0.2)]'
                  : 'bg-canvas/60 text-muted active:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div key={activeTab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line">
          {children}
          <div aria-hidden="true" className="h-[env(safe-area-inset-bottom)]" />
        </div>
        {footer !== undefined ? (
          <div className="shrink-0 border-t border-line bg-panel">
            {footer}
          </div>
        ) : null}
      </section>
    </div>
  )
}
