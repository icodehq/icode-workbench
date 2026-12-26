import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check } from '../icons'

export interface MenuItem {
  key: string
  label: string
  icon?: ReactNode
  /** Optional keyboard hint shown at the trailing edge. */
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  /** Renders a menuitemcheckbox with a leading check state. */
  checked?: boolean
  /** Native tooltip text (used for disabled menu actions). */
  title?: string
  separatorBefore?: boolean
  onSelect: () => void
}

export interface MenuAnchor {
  x: number
  y: number
  /** The element to restore focus to when the menu closes. */
  element?: HTMLElement | null
}

export interface MenuProps {
  open: boolean
  anchor: MenuAnchor | null
  items: MenuItem[]
  onClose: () => void
  ariaLabel?: string
}

const VIEWPORT_MARGIN = 8

/**
 * A fixed, portaled context menu.
 *
 * It is deliberately single-level: the sidebar's actions are short verbs, and
 * nested menus are hard to reach on touch. Focus is trapped only by the menu's
 * own key handling; Tab closes it and lets the normal page order continue.
 */
export function Menu({ open, anchor, items, onClose, ariaLabel = 'Actions' }: MenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const restoreFocus = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState<{
    left: number
    top: number
    originX: number
    originY: number
  } | null>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    restoreFocus.current =
      anchor?.element ??
      (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null)
    const first = items.find((item) => !item.disabled)
    setActiveKey(first?.key ?? null)
    const frame = requestAnimationFrame(() => {
      if (first) itemRefs.current.get(first.key)?.focus()
    })
    return () => {
      cancelAnimationFrame(frame)
      const target = restoreFocus.current
      restoreFocus.current = null
      if (target !== null && target.isConnected) target.focus()
    }
    // Focus should be established once per opening, not on every item update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Reset only when closing; otherwise a closed menu would run a layout effect
  // (and a state update) whenever its parent passes a fresh items array.
  useLayoutEffect(() => {
    if (!open) setPosition(null)
  }, [open])

  useLayoutEffect(() => {
    if (!open || anchor === null || menuRef.current === null) return
    const rect = menuRef.current.getBoundingClientRect()
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN)
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN)
    const left = Math.min(Math.max(anchor.x, VIEWPORT_MARGIN), maxLeft)
    const top = anchor.y + rect.height > window.innerHeight - VIEWPORT_MARGIN
      ? Math.max(VIEWPORT_MARGIN, anchor.y - rect.height - 4)
      : Math.min(Math.max(anchor.y, VIEWPORT_MARGIN), maxTop)
    // Scale from the point that opened the menu, not its center. This keeps the
    // spatial relationship between the trigger/cursor and the surface obvious.
    const originX = Math.min(Math.max(anchor.x - left, 0), rect.width)
    const originY = Math.min(Math.max(anchor.y - top, 0), rect.height)
    setPosition({ left, top, originX, originY })
  }, [anchor, items, open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const onScrollOrResize = (): void => onClose()
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [onClose, open])

  if (!open || anchor === null) return null

  const enabled = items.filter((item) => !item.disabled)
  function move(delta: number): void {
    if (enabled.length === 0) return
    const current = enabled.findIndex((item) => item.key === activeKey)
    const next = enabled[(current + delta + enabled.length) % enabled.length]
    if (next === undefined) return
    setActiveKey(next.key)
    itemRefs.current.get(next.key)?.focus()
  }

  function select(item: MenuItem): void {
    if (item.disabled) return
    onClose()
    item.onSelect()
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      className="menu-enter fixed z-[80] max-h-[min(70dvh,420px)] min-w-[208px] max-w-[240px] overflow-y-auto rounded-md border border-line bg-panel p-1 shadow-panel outline-none"
      style={{
        left: position?.left ?? -9999,
        top: position?.top ?? -9999,
        transformOrigin: position === null
          ? 'left top'
          : `${position.originX}px ${position.originY}px`,
        visibility: position === null ? 'hidden' : 'visible',
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
          return
        }
        if (event.key === 'Tab') {
          onClose()
          return
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(1)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(-1)
          return
        }
        if (event.key === 'Home') {
          event.preventDefault()
          const first = enabled[0]
          if (first) {
            setActiveKey(first.key)
            itemRefs.current.get(first.key)?.focus()
          }
          return
        }
        if (event.key === 'End') {
          event.preventDefault()
          const last = enabled[enabled.length - 1]
          if (last) {
            setActiveKey(last.key)
            itemRefs.current.get(last.key)?.focus()
          }
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          const item = items.find((entry) => entry.key === activeKey)
          if (item) {
            event.preventDefault()
            select(item)
          }
        }
      }}
    >
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {item.separatorBefore && index > 0 ? (
            <div role="separator" className="my-1 h-px bg-line" />
          ) : null}
          <button
            ref={(element) => {
              if (element) itemRefs.current.set(item.key, element)
              else itemRefs.current.delete(item.key)
            }}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            tabIndex={-1}
            disabled={item.disabled}
            aria-disabled={item.disabled || undefined}
            title={item.title}
            className={`flex h-7 w-full items-center gap-2 rounded-[3px] px-2 text-left text-[11.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent ${
              item.disabled
                ? 'cursor-not-allowed text-muted opacity-50'
                : item.danger
                  ? 'text-danger hover:bg-danger/10 focus:bg-danger/10'
                  : 'text-ink hover:bg-panel-raised focus:bg-panel-raised'
            }`}
            onMouseEnter={() => setActiveKey(item.key)}
            onFocus={() => setActiveKey(item.key)}
            onClick={() => select(item)}
          >
            {item.checked !== undefined ? (
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-current">
                {item.checked ? <Check className="h-3 w-3" /> : null}
              </span>
            ) : item.icon ? (
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-current">
                {item.icon}
              </span>
            ) : (
              <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 truncate">{item.label}</span>
            {item.shortcut !== undefined ? (
              <span className="ml-auto shrink-0 pl-3 text-[10px] text-muted">{item.shortcut}</span>
            ) : null}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  )
}
