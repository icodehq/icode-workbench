import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type {
  TerminalLinkAction,
  TerminalLinkRequest,
} from './links/terminal-links'

const VIEWPORT_MARGIN = 8

export function TerminalLinkPopover({
  request,
  label,
  onRun,
  onClose,
}: {
  request: TerminalLinkRequest | null
  label: string
  onRun: (action: TerminalLinkAction) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{
    left: number
    top: number
    originX: number
    originY: number
  } | null>(null)

  useEffect(() => {
    if (request === null) {
      setPosition(null)
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (ref.current?.contains(event.target as Node) === true) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    const onViewportChange = (): void => onClose()
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [onClose, request])

  useLayoutEffect(() => {
    if (request === null || ref.current === null) {
      setPosition(null)
      return
    }
    const rect = ref.current.getBoundingClientRect()
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN)
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN)
    const left = Math.min(Math.max(request.anchorX, VIEWPORT_MARGIN), maxLeft)
    const top = request.anchorY + rect.height + VIEWPORT_MARGIN > window.innerHeight
      ? Math.max(VIEWPORT_MARGIN, request.anchorY - rect.height - VIEWPORT_MARGIN)
      : Math.min(Math.max(request.anchorY + VIEWPORT_MARGIN, VIEWPORT_MARGIN), maxTop)
    setPosition({
      left,
      top,
      originX: Math.min(Math.max(request.anchorX - left, 0), rect.width),
      originY: Math.min(Math.max(request.anchorY - top, 0), rect.height),
    })
  }, [request])

  if (request === null || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className="menu-enter fixed z-[80] w-max min-w-[196px] max-w-[min(22rem,calc(100vw-1rem))] overflow-hidden rounded-md border border-line bg-panel text-ink shadow-panel outline-none"
      style={{
        left: position?.left ?? -9999,
        top: position?.top ?? -9999,
        transformOrigin: position === null
          ? 'left top'
          : `${String(position.originX)}px ${String(position.originY)}px`,
        visibility: position === null ? 'hidden' : 'visible',
      }}
    >
      <div className="border-b border-line px-2 py-1.5">
        <div
          className="truncate font-mono text-[10.5px] text-muted"
          title={request.destination}
        >
          {request.destination}
        </div>
      </div>
      <div className="flex flex-col gap-0.5 p-1">
        {request.actions.map((action) => (
          <button
            key={action.key}
            type="button"
            className="flex min-h-8 w-full items-center rounded-[4px] px-2 py-1 text-left text-[12px] text-ink transition-colors hover:bg-panel-raised focus-visible:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-[0.99] motion-reduce:active:scale-100"
            onClick={() => onRun(action)}
          >
            <span className="min-w-0 flex-1 truncate" title={action.label}>{action.label}</span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}
