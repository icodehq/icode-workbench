import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface DialogProps {
  open: boolean
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  onClose: () => void
  closeLabel?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * A single-layer modal used by the sidebar forms.
 *
 * It traps Tab inside the panel, closes on Escape or a backdrop click, and
 * returns focus to the element that opened it.
 */
export function Dialog({
  open,
  title,
  description,
  children,
  footer,
  onClose,
  closeLabel = 'Close',
  size = 'md',
  className = '',
}: DialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null)

  // On phones the keyboard shrinks the visual viewport without shrinking the
  // layout viewport. Keep the sheet bound to what is actually visible so a
  // focused field is never hidden behind the keyboard.
  useEffect(() => {
    if (!open) {
      setViewport(null)
      return
    }
    if (document.documentElement.dataset.shell !== 'mobile') return
    const vv = window.visualViewport
    if (vv === null) return
    const sync = (): void => {
      setViewport({ top: vv.offsetTop, height: vv.height })
    }
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    restoreFocus.current =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const panel = panelRef.current
    const first =
      panel?.querySelector<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
      )
      ?? panel?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      const target = restoreFocus.current
      restoreFocus.current = null
      if (target !== null && target.isConnected) target.focus()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className="dialog-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={viewport !== null ? { top: viewport.top, height: viewport.height } : undefined}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description !== undefined ? descriptionId : undefined}
        className={`dialog-enter dialog-panel flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-lg border border-line bg-panel outline-none ${
          size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-[720px]' : 'max-w-md'
        } ${className}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
            return
          }
          if (event.key !== 'Tab') return
          const focusable = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE)
          if (!focusable || focusable.length === 0) return
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (!first || !last) return
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[14px] font-semibold tracking-tight text-ink">
              {title}
            </h2>
            {description !== undefined ? (
              <p id={descriptionId} className="mt-1 text-[11.5px] leading-relaxed text-muted">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={closeLabel}
            className="-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={onClose}
          >
            <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        {children === null || children === undefined ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        )}
        {footer !== undefined ? (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
