import { useEffect, useLayoutEffect, useRef } from 'react'
import { X, type LucideIcon } from 'lucide-react'
import { useT } from '../../i18n/use-i18n'
import { cn } from '../../lib/class-names'
import { Button } from './Button'

/** The tab stops a dialog may hold; disabled and non-rendered controls drop out. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Dialogs open on top of each other (a confirmation over a settings dialog).
 * Only the newest one answers Escape; the one below keeps its own listener but
 * yields, so one key press closes one layer.
 */
const openDialogs: number[] = []
let nextDialogId = 0

/** Panel widths shared by the dialogs; a dialog that needs another width owns it. */
const SIZE = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl'
} as const

type DialogProps = {
  /** Accessible name; usually the visible title. */
  label: string
  testId?: string
  size?: keyof typeof SIZE
  /**
   * Overlay stacking class. Dialogs live at z-40; one raised above the rest
   * (an update prompt over a settings sheet) passes its own layer.
   */
  layerClassName?: string
  /**
   * Panel classes for layouts the default `p-6` panel does not fit: a dialog
   * that scrolls as a whole, or a form that owns its header and footer.
   */
  panelClassName?: string
  onClose?: () => void
  /**
   * Escape cancels. Parents without onClose (busy destructive work) keep the
   * dialog pinned, and callers can disable it explicitly.
   */
  closeOnEscape?: boolean
  /**
   * Pressing the dimmed backdrop closes. Off by default: a confirmation is
   * dismissed by answering it, not by a stray click.
   */
  closeOnBackdrop?: boolean
  /** Diagnostics on the overlay, such as `data-blocker`. */
  overlayData?: Record<string, string | undefined>
  /**
   * ARIA role. A dialog that must be answered before the app continues is an
   * `alertdialog`; a form or picker stays a plain `dialog`.
   */
  role?: 'dialog' | 'alertdialog'
  /** Id of the element that carries the dialog's message. */
  describedBy?: string
  children: React.ReactNode
}

/**
 * The dialog frame shared by removal, cleanup and settings prompts.
 *
 * It owns only what every dialog repeats: the dimmed overlay, panel geometry,
 * the dialog role, Escape and optional backdrop dismissal. Content stays with
 * the caller, so a confirmation keeps its own copy and a form keeps its own
 * layout.
 */
export default function Dialog({
  label,
  testId,
  size = 'md',
  layerClassName = 'z-40',
  panelClassName = 'p-6',
  onClose,
  closeOnEscape = true,
  closeOnBackdrop = false,
  overlayData,
  role = 'dialog',
  describedBy,
  children
}: DialogProps): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null)
  const restoreTimer = useRef<number | null>(null)
  // autoFocus runs during commit, before layout effects, so the trigger has to
  // be captured during the first render to be focused again when we close.
  const returnFocus = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  const dialogId = useRef(0)
  if (dialogId.current === 0) dialogId.current = ++nextDialogId

  useEffect(() => {
    const id = dialogId.current
    openDialogs.push(id)
    return () => {
      const index = openDialogs.lastIndexOf(id)
      if (index !== -1) openDialogs.splice(index, 1)
    }
  }, [])

  useEffect(() => {
    if (!closeOnEscape || onClose === undefined) return
    const id = dialogId.current
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // A dialog opened above this one owns the key.
      if (openDialogs.at(-1) !== id) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [closeOnEscape, onClose])

  useLayoutEffect(() => {
    // StrictMode re-runs this effect; a pending restore must not fire then.
    if (restoreTimer.current !== null) {
      window.clearTimeout(restoreTimer.current)
      restoreTimer.current = null
    }
    const node = panel.current
    // A dialog that names its own initial control (autoFocus) keeps it.
    if (node !== null && !node.contains(document.activeElement)) {
      node.focus({ preventScroll: true })
    }
    return () => {
      const target = returnFocus.current
      if (target === null || !target.isConnected) return
      /*
       * Restore after the commit: React runs layout cleanups before it removes
       * the dialog's nodes, and a dialog opened in its place takes focus in the
       * same commit. Waiting a turn lets the successor keep it.
       */
      restoreTimer.current = window.setTimeout(() => {
        restoreTimer.current = null
        const active = document.activeElement
        if (active instanceof Element && active.closest('[role="dialog"]') !== null) return
        if (target.isConnected) target.focus({ preventScroll: true })
      }, 0)
    }
  }, [])

  /**
   * Keep Tab inside the dialog. Without this, focus walks into the workspace
   * behind the scrim while the dialog still owns the interaction.
   */
  const trapTab = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const node = panel.current
    if (node === null) return
    const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (item) => item.getClientRects().length > 0
    )
    if (items.length === 0) {
      event.preventDefault()
      node.focus({ preventScroll: true })
      return
    }
    const first = items.at(0)
    const last = items.at(-1)
    if (first === undefined || last === undefined) return
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === node || !node.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !node.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      {...(overlayData as React.HTMLAttributes<HTMLDivElement> | undefined)}
      className={cn(
        'fixed inset-0 flex items-center justify-center bg-black/60 p-6',
        layerClassName
      )}
      role={role}
      aria-modal="true"
      aria-label={label}
      aria-describedby={describedBy}
      data-testid={testId}
      onMouseDown={
        closeOnBackdrop && onClose !== undefined
          ? (event) => {
              if (event.target === event.currentTarget) onClose()
            }
          : undefined
      }
    >
      <div
        ref={panel}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={cn(
          'icode-modal w-full rounded-lg border border-border bg-card shadow-2xl outline-none',
          SIZE[size],
          panelClassName
        )}
      >
        {children}
      </div>
    </div>
  )
}

type DialogHeaderProps = {
  title: React.ReactNode
  /** Small line above the title, for dialogs that name their scope there. */
  eyebrow?: React.ReactNode
  subtitle?: React.ReactNode
  icon?: LucideIcon
  iconClassName?: string
  /** Shows the close affordance; omit when the dialog must be answered. */
  onClose?: () => void
}

/** The icon-title-close row every dialog repeats at the top of its panel. */
export function DialogHeader({
  title,
  eyebrow,
  subtitle,
  icon: Icon,
  iconClassName = '',
  onClose
}: DialogHeaderProps): React.JSX.Element {
  const t = useT()
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        {eyebrow !== undefined ? (
          <p className="text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
            {eyebrow}
          </p>
        ) : null}
        <div className={cn('flex items-center gap-2', eyebrow !== undefined && 'mt-1')}>
          {Icon !== undefined ? (
            <Icon size={15} className={cn('shrink-0', iconClassName)} />
          ) : null}
          <h2 className="text-[16px] font-semibold">{title}</h2>
        </div>
        {subtitle !== undefined ? (
          <p className="mt-1 text-[11px] text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      {onClose !== undefined ? (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <X size={14} />
        </Button>
      ) : null}
    </div>
  )
}

/** The right-aligned action row at the bottom of a dialog. */
export function DialogFooter({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return <div className={cn('mt-4 flex justify-end gap-2', className)}>{children}</div>
}
