import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'

export interface MobileAction {
  key: string
  label: string
  danger?: boolean
  disabled?: boolean
}

interface MobileActionSheetProps {
  open: boolean
  title?: string
  actions: MobileAction[]
  onSelect: (key: string) => void
  onClose: () => void
}

/**
 * A compact bottom action sheet for a handful of destructive or secondary
 * choices. The full draggable sheet is for worktree content; menus should stay
 * small and dismiss with one tap.
 */
export function MobileActionSheet({
  open,
  title,
  actions,
  onSelect,
  onClose,
}: MobileActionSheetProps) {
  const t = useT()
  const panelRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    restoreFocus.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const timer = window.setTimeout(() => firstRef.current?.focus(), 30)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = [...(panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled])',
      ) ?? [])]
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
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown)
      const target = restoreFocus.current
      restoreFocus.current = null
      if (target !== null && target.isConnected) target.focus()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/45"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? t('Session actions')}
        className="mobile-sheet-enter w-full max-w-[520px] rounded-t-2xl border border-line bg-panel px-2 pb-[max(12px,env(safe-area-inset-bottom))] pt-2"
      >
        {title !== undefined ? (
          <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
            {title}
          </p>
        ) : null}
        {actions.map((action, index) => (
          <button
            key={action.key}
            ref={index === 0 ? firstRef : undefined}
            type="button"
            disabled={action.disabled === true}
            onClick={() => onSelect(action.key)}
            className={`flex h-12 w-full items-center rounded-xl px-3 text-left text-[14px] font-medium transition-colors active:bg-panel-raised disabled:opacity-40 ${
              action.danger === true ? 'text-danger' : 'text-ink'
            }`}
          >
            {action.label}
          </button>
        ))}
        <div className="my-1 h-px bg-line" />
        <button
          type="button"
          onClick={onClose}
          className="flex h-12 w-full items-center justify-center rounded-xl text-[14px] font-medium text-muted active:bg-panel-raised"
        >
          {t('Cancel')}
        </button>
      </div>
    </div>,
    document.body,
  )
}
