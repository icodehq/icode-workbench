import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

import { CloseIcon } from './icons'

export interface RightSidebarTab {
  key: string
  label: string
  /** Optional leading icon. */
  icon?: ReactNode
  /** Optional numeric badge, e.g. member count or active workers. */
  count?: number
  /** Show a small warning dot, e.g. needs-you work. */
  dot?: boolean
  /** Accessible label when it differs from the visible label. */
  ariaLabel?: string
  title?: string
}

export interface RightSidebarProps {
  /** Accessible name of both the aside and its tablist. */
  label: string
  tabs: readonly RightSidebarTab[]
  active: string | null
  onSelect: (key: string) => void
  onClose: () => void
  closeLabel: string
  /** Panel content keyed by tab key. Inactive panels stay mounted but hidden. */
  content: Readonly<Record<string, ReactNode>>
  /** localStorage key for the persisted width; omit to keep width in memory. */
  widthKey?: string
  defaultWidth?: number
  minWidth?: number
  maxWidth?: number
  resizeLabel?: string
}

const DEFAULT_MIN_WIDTH = 280
const DEFAULT_MAX_WIDTH = 560
const DEFAULT_WIDTH = 340

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

function readWidth(widthKey: string | undefined, fallback: number, min: number, max: number): number {
  if (widthKey === undefined || typeof window === 'undefined') return clampWidth(fallback, min, max)
  try {
    const stored = Number(window.localStorage.getItem(widthKey))
    if (Number.isFinite(stored) && stored > 0) return clampWidth(stored, min, max)
  } catch {
    // Per-browser width preference only.
  }
  return clampWidth(fallback, min, max)
}

/**
 * Shared right sidebar shell for chat surfaces: a tab strip, closable panel,
 * and a resizable left edge. Panel content stays mounted across tab switches
 * so file trees, filters and scroll positions survive.
 */
export function RightSidebar({
  label,
  tabs,
  active,
  onSelect,
  onClose,
  closeLabel,
  content,
  widthKey,
  defaultWidth = DEFAULT_WIDTH,
  minWidth = DEFAULT_MIN_WIDTH,
  maxWidth = DEFAULT_MAX_WIDTH,
  resizeLabel = 'Resize sidebar',
}: RightSidebarProps) {
  const [width, setWidth] = useState(() => readWidth(widthKey, defaultWidth, minWidth, maxWidth))
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)

  useEffect(() => {
    if (widthKey === undefined) return
    try {
      window.localStorage.setItem(widthKey, String(width))
    } catch {
      // Storage can be unavailable; the current width still applies.
    }
  }, [width, widthKey])

  const applyWidth = useCallback((next: number) => {
    setWidth(clampWidth(next, minWidth, maxWidth))
  }, [maxWidth, minWidth])

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [width])

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    // Dragging left widens a right-anchored sidebar.
    applyWidth(drag.startWidth + (drag.startX - event.clientX))
  }, [applyWidth])

  const onPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const onResizeKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      applyWidth(width + 16)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      applyWidth(width - 16)
    } else if (event.key === 'Home') {
      event.preventDefault()
      applyWidth(minWidth)
    } else if (event.key === 'End') {
      event.preventDefault()
      applyWidth(maxWidth)
    }
  }, [applyWidth, maxWidth, minWidth, width])

  return (
    <aside
      aria-label={label}
      className="relative flex shrink-0 flex-col overflow-hidden rounded-md border border-line bg-panel"
      style={{ width: `${width}px` }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={resizeLabel}
        aria-valuenow={width}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        tabIndex={0}
        className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onResizeKeyDown}
      />
      <div
        role="tablist"
        aria-label={label}
        className="flex h-10 shrink-0 items-center gap-4 border-b border-line px-3"
      >
        {tabs.map((tab) => {
          const selected = active === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={tab.ariaLabel ?? tab.label}
              title={tab.title ?? tab.label}
              onClick={() => onSelect(tab.key)}
              className={`-mb-px inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-0 text-[12px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent ${
                selected ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.dot === true ? (
                <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              ) : null}
              {tab.count !== undefined && tab.count > 0 ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-panel-raised px-1 font-mono text-[9px] tabular-nums text-muted">
                  {tab.count}
                </span>
              ) : null}
            </button>
          )
        })}
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
          className="ml-auto grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <CloseIcon className="h-3 w-3" />
        </button>
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.key}
          role="tabpanel"
          aria-label={tab.label}
          className={active === tab.key ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
        >
          {content[tab.key]}
        </div>
      ))}
    </aside>
  )
}
